import { depositPieceFile, PostgresFolderStore, resolveDepotLink, type AddPieceFileError, type Db, type DepotView } from "@timbak/db";
import { normalizeMime, type FileMime } from "@timbak/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { createBoundedRateLimiter } from "../auth/rate-limit.js";
import { stripJpegMetadata, stripPngMetadata } from "../depot/metadata.js";
import { DEPOT_ASSETS, DEPOT_PAGE_HTML } from "../depot/page.js";
import { tokenHash, TOKEN_FORMAT, type DepotLinkConfig } from "../folders/depot-link.js";
import type { FolderEnqueue } from "../folders/jobs.js";

/*
 * Page publique de dépôt (T3.3 étape 2, ADR-042) : sans session. Le jeton arrive dans l'en-tête `X-Depot-Token`
 * (jamais dans l'adresse) et n'est jamais journalisé. Lecture par `depot_resolve` seulement ; écriture par
 * `addPieceFile` sous SYSTEM. Aucun téléchargement : les fichiers déposés ne ressortent jamais par ici.
 */
export const DEPOT_CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'";
const PUBLIC = { access: "public" as const };
const MAX_PHOTO_BYTES = 3 * 1024 * 1024;
const MAX_PDF_BYTES = 10 * 1024 * 1024;
const UPLOAD_TYPES = ["image/jpeg", "image/png", "application/pdf"];

export interface DepotDeps {
  db: Db;
  now: () => Date;
  depot: DepotLinkConfig | null;
  /** Avis automatique sur la pièce (tâche de fond facultative) ; absent = pas d'avis. */
  folderEnqueue?: FolderEnqueue | null;
}

/** Mêmes en-têtes partout sous /depot (garde-fous de Nicolas, ADR-032 pour le masquage). */
function secure(reply: FastifyReply): FastifyReply {
  return reply
    .header("x-robots-tag", "noindex, nofollow")
    .header("referrer-policy", "no-referrer")
    .header("cache-control", "no-store")
    .header("x-content-type-options", "nosniff")
    .header("content-security-policy", DEPOT_CSP)
    .header("cross-origin-resource-policy", "same-origin");
}
const notFound = (reply: FastifyReply) => secure(reply).code(404).send({ error: "INTROUVABLE" });
const refuse = (reply: FastifyReply, status: number, error: string) => secure(reply).code(status).send({ error });

/** Jeton de l'en-tête, seulement s'il a la bonne forme (aucune requête en base sinon). */
function tokenOf(request: FastifyRequest): string | null {
  const v = request.headers["x-depot-token"];
  return typeof v === "string" && TOKEN_FORMAT.test(v) ? v : null;
}

function sniff(b: Buffer): FileMime | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (b.length >= 5 && b.subarray(0, 5).toString("latin1") === "%PDF-") return "application/pdf";
  return null;
}

const DEPOSIT_ERRORS: Record<AddPieceFileError, [number, string]> = {
  LIEN_INVALIDE: [404, "INTROUVABLE"],
  PIECE_INTROUVABLE: [404, "INTROUVABLE"],
  PIECE_FERMEE: [409, "PIECE_FERMEE"],
  FORMAT_REFUSE: [415, "FORMAT_REFUSE"],
  TROP_DE_FICHIERS: [409, "TROP_DE_FICHIERS"],
  TROP_DE_DEPOTS: [429, "TROP_DE_DEPOTS"],
  DOSSIER_PLEIN: [409, "DOSSIER_PLEIN"],
  PLACE_PLEINE: [409, "PLACE_PLEINE"],
};

declare module "fastify" {
  interface FastifyRequest {
    depotView?: DepotView;
  }
}

export function depotRoutes(app: FastifyInstance, deps: DepotDeps): void {
  const clock = () => deps.now().getTime();
  // Limites par adresse, en mémoire, bornées (la limite par lien est comptée en base).
  const readLimiter = createBoundedRateLimiter({ max: 120, windowMs: 60_000, maxKeys: 20_000, now: clock });
  const depositLimiter = createBoundedRateLimiter({ max: 60, windowMs: 3_600_000, maxKeys: 20_000, now: clock });
  const store = new PostgresFolderStore();

  app.get("/depot", { config: PUBLIC }, async (_request, reply) => {
    if (!deps.depot) return notFound(reply);
    return secure(reply).header("content-type", "text/html; charset=utf-8").send(DEPOT_PAGE_HTML);
  });

  // Le navigateur du client demande toujours une icône : réponse vide, sans erreur dans sa console.
  app.get("/favicon.ico", { config: PUBLIC }, async (_request, reply) => secure(reply).code(204).send());

  app.get<{ Params: { name: string } }>("/depot/assets/:name", { config: PUBLIC }, async (request, reply) => {
    const asset = Object.hasOwn(DEPOT_ASSETS, request.params.name) ? DEPOT_ASSETS[request.params.name] : undefined;
    if (!deps.depot || !asset) return notFound(reply);
    return secure(reply).header("content-type", asset.type).send(asset.body);
  });

  app.get("/depot/etat", { config: PUBLIC }, async (request, reply) => {
    if (!readLimiter.hit(request.ip)) return refuse(reply, 429, "TROP_D_ESSAIS");
    const token = tokenOf(request);
    if (!deps.depot || !token) return notFound(reply);
    const view = await resolveDepotLink(deps.db, tokenHash(token));
    if (!view) return notFound(reply);
    // Liste fermée : rien d'autre ne sort (ni client, ni montant, ni identifiant d'entreprise ou de dossier).
    return secure(reply)
      .header("content-type", "application/json; charset=utf-8")
      .send({
        companyName: view.companyName,
        folderTitle: view.folderTitle,
        pieces: view.pieces.map((p) => ({ id: p.id, label: p.label, instructions: p.instructions, accept: p.accept, state: p.state, reason: p.reason, files: p.files })),
      });
  });

  void app.register(async (scope) => {
    // Corps brut, plafond le plus haut (PDF) ; la photo est revérifiée à 3 Mo après lecture.
    scope.addContentTypeParser(UPLOAD_TYPES, { parseAs: "buffer", bodyLimit: MAX_PDF_BYTES }, (_req, body, done) => done(null, body));

    scope.post<{ Params: { pieceId: string } }>(
      "/depot/pieces/:pieceId",
      {
        config: PUBLIC,
        // Avant de lire le corps : forme du jeton, limite par adresse, lien valable. Sinon rien n'est lu.
        preParsing: async (request, reply, payload) => {
          if (!depositLimiter.hit(request.ip)) {
            await refuse(reply, 429, "TROP_D_ESSAIS");
            return payload;
          }
          const token = tokenOf(request);
          const view = deps.depot && token ? await resolveDepotLink(deps.db, tokenHash(token)) : null;
          if (!view) {
            await notFound(reply);
            return payload;
          }
          request.depotView = view;
          return payload;
        },
      },
      async (request, reply) => {
        const view = request.depotView;
        if (!view) return notFound(reply);
        const body = request.body;
        if (!Buffer.isBuffer(body) || body.length === 0) return refuse(reply, 415, "FICHIER_INVALIDE");
        const declared = normalizeMime(request.headers["content-type"]);
        const real = sniff(body);
        if (!real || real !== declared) return refuse(reply, 415, "FICHIER_INVALIDE");
        if (real !== "application/pdf" && body.length > MAX_PHOTO_BYTES) return refuse(reply, 413, "TROP_GROS");
        const bytes = real === "image/jpeg" ? stripJpegMetadata(body) : real === "image/png" ? stripPngMetadata(body) : body;
        if (!bytes) return refuse(reply, 415, "FICHIER_INVALIDE");
        const r = await depositPieceFile(deps.db, view, { pieceId: request.params.pieceId, mime: real, bytes, now: deps.now(), store });
        if ("error" in r) {
          const [status, code] = DEPOSIT_ERRORS[r.error];
          return refuse(reply, status, code);
        }
        // Après validation de la transaction : l'avis est facultatif, son absence ne bloque jamais le dépôt.
        if (r.aiStatus === "A_FAIRE" && deps.folderEnqueue) await deps.folderEnqueue({ orgId: view.orgId, fileId: r.fileId }).catch(() => request.log.warn({ code: "AVIS_NON_PROGRAMME" }, "avis non programmé"));
        return secure(reply).code(201).send({ state: "RECUE" });
      },
    );
  });
}
