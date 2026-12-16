import {
  bumpDailyCount,
  getRequestLink,
  insertClientRequest,
  organizations,
  orgTerritory,
  renewRequestLink,
  requestLinkItems,
  resolveRequestLink,
  revokeRequestLink,
  withOrgContext,
  type Db,
  type OrgContext,
  type RequestLinkView,
  type Role,
  type Tx,
} from "@timbak/db";
import { localDate, REQUEST_LIMITS, requestFormSchema, UNIT_LABELS, wishedWindow, type StockUnit, type StoredRequestForm } from "@timbak/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { authOf, type AuthContext } from "../auth/plugin.js";
import { createBoundedRateLimiter } from "../auth/rate-limit.js";
import { evaluateRequest } from "../requests/evaluate.js";
import type { RequestEnqueue } from "../requests/jobs.js";
import { checkIssuedAt, REQUEST_TOKEN_FORMAT, requestLinkToken, requestLinkUrl, requestTokenHash, signIssuedAt, type RequestLinkConfig } from "../requests/link-token.js";
import { DEMANDE_ASSETS, DEMANDE_PAGE_HTML, demandeInfoLine } from "../requests/page.js";
import { DEPOT_CSP } from "./depot.js";

/*
 * Lien de demande public (T4.1 étape 2, ADR-045), au niveau de la page de dépôt (ADR-042) : sans session, jeton dans
 * l'en-tête `X-Demande-Token` (jamais dans l'adresse, jamais journalisé). Seule lecture : `request_private.link_resolve` ;
 * tout le reste (articles proposés, écriture de la demande) se fait sous SYSTEM dans l'entreprise du lien.
 */
const PUBLIC = { access: "public" as const };
const ADMIN_ONLY: { access: "auth"; roles: Role[] } = { access: "auth", roles: ["ADMIN"] };
const ctxOf = (a: AuthContext): OrgContext => ({ orgId: a.orgId, userId: a.userId, role: a.role });
/** Envois acceptés par lien et par jour (comptés en base). */
const LINK_DAILY_MAX = 50;

export interface RequestLinkDeps {
  db: Db;
  now: () => Date;
  requestLink: RequestLinkConfig | null;
  /** Lecture par l'assistant (tâche de fond facultative) ; absente = rattrapage plus tard. */
  requestEnqueue?: RequestEnqueue | null;
}

/** Mêmes en-têtes partout sous /demande, réponses d'erreur comprises. */
export function secureDemande(reply: FastifyReply): FastifyReply {
  return reply
    .header("x-robots-tag", "noindex, nofollow")
    .header("referrer-policy", "no-referrer")
    .header("cache-control", "no-store")
    .header("x-content-type-options", "nosniff")
    .header("content-security-policy", DEPOT_CSP)
    .header("cross-origin-resource-policy", "same-origin");
}
const notFound = (reply: FastifyReply) => secureDemande(reply).code(404).send({ error: "INTROUVABLE" });
const refuse = (reply: FastifyReply, status: number, error: string) => secureDemande(reply).code(status).send({ error });

function tokenOf(request: FastifyRequest): string | null {
  const v = request.headers["x-demande-token"];
  return typeof v === "string" && REQUEST_TOKEN_FORMAT.test(v) ? v : null;
}

declare module "fastify" {
  interface FastifyRequest {
    demandeLink?: RequestLinkView & { tokenSha256: string };
  }
}

const unitLabel = (u: string) => (Object.hasOwn(UNIT_LABELS, u) ? UNIT_LABELS[u as StockUnit].plural : u);

/** Adresse du lien actif, ou null (jamais activé, coupé, ou secret changé depuis). */
async function activeUrl(tx: Tx, cfg: RequestLinkConfig | null, orgId: string): Promise<string | null> {
  const link = await getRequestLink(tx);
  if (!cfg || !link || link.revokedAt) return null;
  const token = requestLinkToken(cfg.secret, orgId, link.keyVersion);
  return requestTokenHash(token) === link.tokenSha256 ? requestLinkUrl(cfg.publicUrl, token) : null;
}

export function requestLinkRoutes(app: FastifyInstance, deps: RequestLinkDeps): void {
  const clock = () => deps.now().getTime();
  // Limites par adresse, en mémoire, bornées (la limite par lien est comptée en base).
  const readLimiter = createBoundedRateLimiter({ max: 120, windowMs: 60_000, maxKeys: 20_000, now: clock });
  const sendLimiter = createBoundedRateLimiter({ max: 5, windowMs: 3_600_000, maxKeys: 20_000, now: clock });
  const cfg = deps.requestLink;

  // ——— Dirigeant : son lien ———

  const run = <T>(a: AuthContext, fn: (tx: Tx) => Promise<T>) => withOrgContext(deps.db, ctxOf(a), fn);

  app.get("/requests/link", { config: ADMIN_ONLY }, async (request) => {
    const a = authOf(request);
    return run(a, async (tx) => {
      const url = await activeUrl(tx, cfg, a.orgId);
      return { available: cfg !== null, active: url !== null, url };
    });
  });

  app.post("/requests/link/renew", { config: ADMIN_ONLY }, async (request, reply) => {
    const a = authOf(request);
    if (!cfg) return reply.code(409).send({ error: "LIEN_INDISPONIBLE" });
    const r = await run(a, async (tx) => {
      // Pas de page au nom de n'importe qui : raison sociale et SIRET obligatoires (même garde qu'ADR-042).
      const [org] = await tx.select({ legalName: organizations.legalName, siret: organizations.siret }).from(organizations);
      if (!org?.legalName?.trim() || !org.siret?.trim()) return null;
      const version = await renewRequestLink(tx, (v) => requestTokenHash(requestLinkToken(cfg.secret, a.orgId, v)));
      return requestLinkUrl(cfg.publicUrl, requestLinkToken(cfg.secret, a.orgId, version));
    });
    if (r === null) return reply.code(412).send({ error: "IDENTITE_MANQUANTE" });
    return reply.code(201).send({ available: true, active: true, url: r });
  });

  app.post("/requests/link/revoke", { config: ADMIN_ONLY }, async (request) => {
    const a = authOf(request);
    await run(a, (tx) => revokeRequestLink(tx, deps.now()));
    return { available: cfg !== null, active: false, url: null };
  });

  // ——— Page publique ———

  app.get("/demande", { config: PUBLIC }, async (_request, reply) => {
    if (!cfg) return notFound(reply);
    return secureDemande(reply).header("content-type", "text/html; charset=utf-8").send(DEMANDE_PAGE_HTML);
  });

  app.get<{ Params: { name: string } }>("/demande/assets/:name", { config: PUBLIC }, async (request, reply) => {
    const asset = Object.hasOwn(DEMANDE_ASSETS, request.params.name) ? DEMANDE_ASSETS[request.params.name] : undefined;
    if (!cfg || !asset) return notFound(reply);
    return secureDemande(reply).header("content-type", asset.type).send(asset.body);
  });

  app.get("/demande/formulaire", { config: PUBLIC }, async (request, reply) => {
    if (!readLimiter.hit(request.ip)) return refuse(reply, 429, "TROP_D_ESSAIS");
    const token = tokenOf(request);
    if (!cfg || !token) return notFound(reply);
    const sha = requestTokenHash(token);
    const link = await resolveRequestLink(deps.db, sha);
    if (!link) return notFound(reply);
    const items = await withOrgContext(deps.db, { orgId: link.orgId, role: "SYSTEM" }, (tx) => requestLinkItems(tx), { readOnly: true });
    // Liste fermée : raison sociale, libellés et unités cochés (jamais un prix), heure d'ouverture signée.
    return secureDemande(reply)
      .header("content-type", "application/json; charset=utf-8")
      .send({
        companyName: link.companyName,
        items: items.map((i) => ({ id: i.id, label: i.label, unit: unitLabel(i.unit) })),
        issuedAt: signIssuedAt(cfg.secret, sha, deps.now()),
        info: demandeInfoLine(link.companyName),
      });
  });

  app.post(
    "/demande/envoi",
    {
      config: PUBLIC,
      bodyLimit: REQUEST_LIMITS.formBytes,
      // Avant de lire le corps : limite par adresse, forme du jeton, lien valable. Sinon rien n'est lu.
      preParsing: async (request, reply, payload) => {
        if (!sendLimiter.hit(request.ip)) {
          await refuse(reply, 429, "TROP_DE_DEMANDES");
          return payload;
        }
        const token = tokenOf(request);
        const sha = cfg && token ? requestTokenHash(token) : null;
        const link = sha ? await resolveRequestLink(deps.db, sha) : null;
        if (!link || !sha) {
          await notFound(reply);
          return payload;
        }
        request.demandeLink = { ...link, tokenSha256: sha };
        return payload;
      },
    },
    async (request, reply) => {
      const link = request.demandeLink;
      if (!link || !cfg) return notFound(reply);
      const parsed = requestFormSchema.safeParse(request.body);
      if (!parsed.success) return refuse(reply, 400, "DONNEES_INVALIDES");
      const f = parsed.data;
      const thanks = () => secureDemande(reply).code(201).send({ companyName: link.companyName });
      // Robot (champ piège rempli, heure forgée, envoi en moins de 3 s) : même réponse qu'un envoi réussi, rien écrit.
      if (f.trap !== "") return thanks();
      const issued = checkIssuedAt(cfg.secret, link.tokenSha256, f.issuedAt, deps.now());
      if (issued === "FORGEE" || issued === "TROP_TOT") return thanks();
      if (issued === "A_RECHARGER") return refuse(reply, 400, "PAGE_A_RECHARGER");
      const other = f.other?.trim() || null;
      const details = f.details?.trim() || "";
      if (f.items.length === 0 && !other && !details) return refuse(reply, 400, "DEMANDE_VIDE");

      const now = deps.now();
      const seen = new Set<string>();
      const form: StoredRequestForm = { items: f.items.filter((i) => !seen.has(i.itemId) && seen.add(i.itemId)), other };
      const wanted = [details, other ? `Autre chose : ${other}` : ""].filter((s) => s !== "").join("\n\n");
      const r = await withOrgContext(deps.db, { orgId: link.orgId, role: "SYSTEM" }, async (tx) => {
        const today = localDate(now, await orgTerritory(tx));
        if (!(await bumpDailyCount(tx, today, "link", LINK_DAILY_MAX))) return null;
        const wished = wishedWindow({ kind: f.when, date: f.date ?? null }, today);
        const { id } = await insertClientRequest(tx, {
          source: "LIEN",
          receivedAt: now,
          contact: { name: f.name, email: f.email ?? null, phone: f.phone ?? null, address: f.address ?? null },
          wanted,
          form,
          wishedKind: wished.kind,
          wishedDate: wished.date,
          wishedFrom: wished.from,
          wishedTo: wished.to,
          // Rien d'écrit à la main : aucune lecture par l'assistant, la couleur est posée tout de suite par le code.
          readingState: wanted === "" ? "LUE" : "A_LIRE",
        });
        if (wanted === "") await evaluateRequest(tx, id, now);
        return { id, toRead: wanted !== "" };
      });
      if (!r) return refuse(reply, 429, "TROP_DE_DEMANDES");
      // Après validation de la transaction : la lecture est facultative, le rattrapage la reprend si la file est coupée.
      if (r.toRead && deps.requestEnqueue) {
        await deps.requestEnqueue({ orgId: link.orgId, requestId: r.id }).catch(() => request.log.warn({ code: "LECTURE_NON_PROGRAMMEE" }, "lecture non programmée"));
      }
      return thanks();
    },
  );
}
