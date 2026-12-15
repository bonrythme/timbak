import { createHash } from "node:crypto";
import {
  appendSignedVersion,
  archiveExternalDocument,
  createExternalDocument,
  getDocumentEmailDraft,
  prepareDocumentEmail,
  getExternalDocument,
  leaderSignatures,
  listExternalDocuments,
  organizations,
  orgTerritory,
  readVersionFile,
  withOrgContext,
  type Db,
  type OrgContext,
  type Role,
} from "@timbak/db";
import { documentEmailDraftSchema, documentFileName, documentEmailRequestSchema, documentEmailResponseSchema, documentSignRequestSchema, EXTERNAL_DOC_LIMITS, externalDocumentDtoSchema, externalDocumentListItemDtoSchema, localDate } from "@timbak/shared";
import { isNull } from "drizzle-orm";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { authOf, type AuthContext } from "../auth/plugin.js";
import { inspectExternalPdf, signExternalPdf } from "../pdf/sign-external.js";

/**
 * Documents importés à signer (T3.3 étape 1, ADR-041). Dirigeant uniquement : la pose de la signature est de niveau 3,
 * seule cette route la fait, à la demande du dirigeant connecté. Aucun appel à l'IA.
 */
const ADMIN_ONLY: { access: "auth"; roles: Role[] } = { access: "auth", roles: ["ADMIN"] };
const ctxOf = (a: AuthContext): OrgContext => ({ orgId: a.orgId, userId: a.userId, role: a.role });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type DocSignError = Extract<Awaited<ReturnType<typeof appendSignedVersion>>, { error: unknown }>["error"];
const SIGN_STATUS: Record<DocSignError, number> = { INTROUVABLE: 404, DOCUMENT_CHANGE: 409, TROP_DE_VERSIONS: 409, PLACE_PLEINE: 413, FICHIER_PURGE: 410 };

const listQuerySchema = z.object({ archived: z.enum(["0", "1"]).optional(), q: z.string().max(100).optional() }).strict();

export interface DocumentDeps {
  db: Db;
  now: () => Date;
}

/** Titre envoyé encodé (URI) dans un en-tête ; caractères de contrôle remplacés par des espaces. */
export function parseTitle(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return null;
  }
  const title = decoded.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ").replace(/\s+/g, " ").trim();
  return title.length >= 1 && title.length <= EXTERNAL_DOC_LIMITS.titleMax ? title : null;
}

/**
 * `Content-Disposition` sûr : aucun saut de ligne, guillemet, barre ni point-virgule ; repli ASCII + forme encodée.
 */
export function contentDisposition(title: string, signed: boolean): string {
  const name = documentFileName(title, signed);
  const ascii = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z0-9 ._()-]/g, "_");
  const encoded = encodeURIComponent(name).replace(/[!'()*~]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

export function documentRoutes(app: FastifyInstance, deps: DocumentDeps): void {
  const refuse = (reply: FastifyReply, status: number, error: string) => reply.code(status).send({ error });

  void app.register(async (scope) => {
    // Analyseur limité à ce périmètre : le reste de l'API n'accepte toujours que du JSON.
    scope.addContentTypeParser("application/pdf", { parseAs: "buffer", bodyLimit: EXTERNAL_DOC_LIMITS.maxBytes }, (_req, body, done) => done(null, body));

    scope.post("/documents", { config: ADMIN_ONLY, bodyLimit: EXTERNAL_DOC_LIMITS.maxBytes }, async (req, reply) => {
      const auth = authOf(req);
      const title = parseTitle(req.headers["x-document-title"]);
      if (!title || !Buffer.isBuffer(req.body)) return refuse(reply, 400, "DONNEES_INVALIDES");
      const rawClient = req.headers["x-client-id"];
      const clientId = typeof rawClient === "string" && rawClient.trim() !== "" ? rawClient.trim() : null;
      if (clientId && !UUID.test(clientId)) return refuse(reply, 404, "CLIENT_INTROUVABLE");
      const pdf = req.body;
      const inspected = await inspectExternalPdf(pdf);
      if (!inspected.ok) return refuse(reply, inspected.reason === "TROP_GROS" ? 413 : 400, inspected.reason);
      const r = await withOrgContext(deps.db, ctxOf(auth), async (tx) => {
        const c = await createExternalDocument(tx, { title, clientId, pdf, pageCount: inspected.pageCount, hasPriorSignature: inspected.hasPriorSignature, by: auth.userId, now: deps.now() });
        return "error" in c ? c : { doc: await getExternalDocument(tx, c.id) };
      });
      if ("error" in r) return refuse(reply, r.error === "PLACE_PLEINE" ? 413 : 404, r.error);
      return reply.code(201).send(externalDocumentDtoSchema.parse(r.doc));
    });
  });

  app.get("/documents", { config: ADMIN_ONLY }, async (req, reply) => {
    const q = listQuerySchema.safeParse(req.query);
    if (!q.success) return refuse(reply, 400, "DONNEES_INVALIDES");
    const rows = await withOrgContext(deps.db, ctxOf(authOf(req)), (tx) => listExternalDocuments(tx, { archived: q.data.archived === "1", q: q.data.q ?? null }));
    return rows.map((r) => externalDocumentListItemDtoSchema.parse(r));
  });

  app.get<{ Params: { id: string } }>("/documents/:id", { config: ADMIN_ONLY }, async (req, reply) => {
    const doc = await withOrgContext(deps.db, ctxOf(authOf(req)), (tx) => getExternalDocument(tx, req.params.id));
    if (!doc) return refuse(reply, 404, "INTROUVABLE");
    return externalDocumentDtoSchema.parse(doc);
  });

  app.get<{ Params: { id: string; seq: string } }>("/documents/:id/versions/:seq/file", { config: ADMIN_ONLY }, async (req, reply) => {
    const seq = /^\d{1,2}$/.test(req.params.seq) ? Number(req.params.seq) : NaN;
    if (!Number.isInteger(seq)) return refuse(reply, 404, "INTROUVABLE");
    const file = await withOrgContext(deps.db, ctxOf(authOf(req)), (tx) => readVersionFile(tx, req.params.id, seq));
    if (!file) return refuse(reply, 404, "INTROUVABLE");
    if (!file.content) return refuse(reply, 410, "FICHIER_PURGE");
    return reply
      .header("x-content-type-options", "nosniff")
      .header("content-security-policy", "sandbox")
      .header("cache-control", "private, no-store")
      .header("content-disposition", contentDisposition(file.title, seq > 0))
      .type("application/pdf")
      .send(file.content);
  });

  app.post<{ Params: { id: string } }>("/documents/:id/sign", { config: ADMIN_ONLY }, async (req, reply) => {
    const body = documentSignRequestSchema.safeParse(req.body);
    if (!body.success) return refuse(reply, 400, "DONNEES_INVALIDES");
    const auth = authOf(req);
    const now = deps.now();
    const r = await withOrgContext(deps.db, ctxOf(auth), async (tx): Promise<{ status: number; error: string } | { seq: number; sha256: string; folder?: string }> => {
      const doc = await getExternalDocument(tx, req.params.id);
      if (!doc) return { status: 404, error: "INTROUVABLE" };
      if (body.data.placements.some((p) => p.page > doc.pageCount)) return { status: 400, error: "PAGE_INCONNUE" };
      // Signature actuelle, lue au moment de l'incrustation (la RLS ne la montre qu'au dirigeant).
      const [sig] = await tx.select({ png: leaderSignatures.imagePng }).from(leaderSignatures).where(isNull(leaderSignatures.replacedAt));
      if (!sig) return { status: 412, error: "SIGNATURE_MANQUANTE" };
      const [org] = await tx.select().from(organizations);
      const needsStamp = body.data.placements.some((p) => p.kind === "COMPLET");
      if (needsStamp && (!org?.legalName || !org.addressLine1 || !org.postalCode || !org.city)) return { status: 412, error: "IDENTITE_MANQUANTE" };
      const signedOn = localDate(now, await orgTerritory(tx));
      const png = Buffer.from(sig.png);
      const stamp = { legalName: org?.legalName ?? "", addressLine1: org?.addressLine1 ?? "", addressLine2: org?.addressLine2 ?? null, postalCode: org?.postalCode ?? "", city: org?.city ?? "", siret: org?.siret ?? null };
      const out = await appendSignedVersion(tx, {
        documentId: doc.id,
        baseSeq: body.data.baseSeq,
        expectedSha256: body.data.expectedSha256,
        expectedLatestSeq: body.data.expectedLatestSeq,
        placements: body.data.placements,
        by: auth.userId,
        now,
        // Relue une fois les verrous pris : une signature remplacée pendant l'attente est bien celle posée.
        sign: async (basePdf) => {
          const [current] = await tx.select({ png: leaderSignatures.imagePng }).from(leaderSignatures).where(isNull(leaderSignatures.replacedAt));
          const used = current ? Buffer.from(current.png) : png;
          return {
            pdf: await signExternalPdf({ pdf: basePdf, placements: body.data.placements, signaturePng: used, stamp, signedOn }),
            signatureSha256: createHash("sha256").update(used).digest("hex"),
          };
        },
      });
      if ("error" in out) {
        return { status: SIGN_STATUS[out.error], error: out.error };
      }
      // Pièce d'un dossier : dire à l'écran si la version signée y est revenue.
      return { seq: out.seq, sha256: out.sha256, ...(out.folder ? { folder: out.folder } : {}) };
    });
    if ("error" in r) return refuse(reply, r.status, r.error);
    req.log.info({ documentId: req.params.id, seq: r.seq, blocs: body.data.placements.length }, "document signé");
    return r;
  });

  const EMAIL_STATUS = { INTROUVABLE: 404, DOCUMENT_CHANGE: 409, FICHIER_PURGE: 409, ENVOI_EN_COURS: 409 } as const;

  /** Envoi au client : texte d'un modèle fixe, adresse de la fiche du client relié, dernière version (l'original si rien n'est signé). */
  app.get<{ Params: { id: string } }>("/documents/:id/email-draft", { config: ADMIN_ONLY }, async (req, reply) => {
    const auth = authOf(req);
    const r = await withOrgContext(deps.db, ctxOf(auth), (tx) => getDocumentEmailDraft(tx, req.params.id, auth.userId));
    if ("error" in r) return refuse(reply, EMAIL_STATUS[r.error], r.error);
    return documentEmailDraftSchema.parse(r);
  });

  /** Prépare l'envoi (niveau 2) ; l'écran le valide par `POST /actions/:id/approve`, puis 5 s d'annulation. */
  app.post<{ Params: { id: string } }>("/documents/:id/email", { config: ADMIN_ONLY }, async (req, reply) => {
    const body = documentEmailRequestSchema.safeParse(req.body);
    if (!body.success) return refuse(reply, 400, "DONNEES_INVALIDES");
    const auth = authOf(req);
    const r = await withOrgContext(deps.db, ctxOf(auth), (tx) => prepareDocumentEmail(tx, { orgId: auth.orgId, userId: auth.userId, documentId: req.params.id, req: body.data }));
    if ("error" in r) return refuse(reply, EMAIL_STATUS[r.error], r.error);
    return reply.code(201).send(documentEmailResponseSchema.parse(r));
  });

  app.post<{ Params: { id: string } }>("/documents/:id/archive", { config: ADMIN_ONLY }, async (req, reply) => {
    const ok = await withOrgContext(deps.db, ctxOf(authOf(req)), (tx) => archiveExternalDocument(tx, req.params.id, deps.now()));
    if (!ok) return refuse(reply, 404, "INTROUVABLE");
    return reply.code(204).send();
  });
}
