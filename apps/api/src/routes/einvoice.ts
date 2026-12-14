import { createHash, randomBytes } from "node:crypto";
import {
  cancelStatusRequest,
  consumeActivationLink,
  countToReview,
  disconnectConnection,
  getConnection,
  getReceived,
  getReceivedFile,
  getSealedToken,
  listReceived,
  organizations,
  pendingRequestOf,
  requestStatus,
  reportsOverview,
  requestSync,
  retryReport,
  saveConnection,
  setConnectionState,
  startActivation,
  unblockStatusRequest,
  users,
  withOrgContext,
  type ConnectionState,
  type Db,
  type OrgContext,
  type Role,
  type Tx,
} from "@timbak/db";
import {
  activationResponseSchema,
  activationSiren,
  einvoiceStatusSchema,
  receivedInvoiceDetailSchema,
  receivedInvoiceListSchema,
  refusalCode,
  reportsOverviewSchema,
  statusRequestBodySchema,
  statusRequestResponseSchema,
  type EinvoiceStatusDto,
} from "@timbak/shared";
import { eq } from "drizzle-orm";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { authOf, type AuthContext } from "../auth/plugin.js";
import { createRateLimiter } from "../auth/rate-limit.js";
import { openToken, sealToken } from "../einvoice/token-crypto.js";
import { freshTokens, markUnauthorized, openTokens, sealTokens, withOrgSyncLock, type EinvoiceDeps } from "../einvoice/tokens.js";
import type { EinvoiceQueue } from "../einvoice/bull-einvoice.js";
import type { EInvoicePlatform, PlatformTokens } from "../providers/einvoice.js";
import { todayInParis } from "./tax-data.js";

/*
 * Factures électroniques : activation (T2.4 étape 3a, ADR-032). Dirigeant seulement (le salarié reçoit 403).
 * Le lien vers l'inscription de la plateforme (contrôle d'identité payé par Timbak) n'est fabriqué que par
 * `POST /einvoice/activation`, sous le verrou de `startActivation`. Le retour d'inscription est la seule route publique :
 * limitée par adresse, `code` et `state` jamais gardés ni journalisés, lien à usage unique de la session d'origine.
 * Aucun outil de l'assistant ne touche à ces routes.
 */

const ADMIN_ONLY: { access: "auth"; roles: Role[] } = { access: "auth", roles: ["ADMIN"] };
const ctxOf = (a: AuthContext): OrgContext => ({ orgId: a.orgId, userId: a.userId, role: a.role });
const DAY_MS = 24 * 60 * 60_000;
const LIVE: ConnectionState[] = ["EN_VERIFICATION", "NON_INSCRIT", "ACTIF"];
export const EINVOICE_CALLBACK_PATH = "/einvoice/callback";

export interface EinvoiceRouteDeps {
  db: Db;
  now: () => Date;
  platform: EInvoicePlatform | null;
  tokenKey: Buffer;
  dailyActivations: number;
  /** File des lectures et des envois ; absente = [Actualiser] indisponible. */
  queue: EinvoiceQueue | null;
}

const callbackQuery = z.object({
  state: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  code: z.string().min(1).max(2048).optional(),
  error: z.string().max(200).optional(),
});

const b64url = (b: Buffer) => b.toString("base64url");
const sha256Hex = (s: string) => createHash("sha256").update(s).digest("hex");

/** Page de fin d'inscription : française, sans script, sans rien de la requête. */
function page(reply: FastifyReply, status: number, title: string, text: string) {
  const html = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Timbak</title>
<style>body{font-family:system-ui,sans-serif;font-size:18px;max-width:32rem;margin:15vh auto;padding:0 1.5rem;color:#1f2a24;line-height:1.5}h1{font-size:1.4rem}</style></head>
<body><h1>${title}</h1><p>${text}</p></body></html>`;
  return reply
    .code(status)
    .header("content-type", "text/html; charset=utf-8")
    .header("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'")
    .header("cache-control", "no-store")
    .header("referrer-policy", "no-referrer")
    .send(html);
}
const AGAIN = "Revenez dans Timbak et recommencez l'activation.";

async function orgSiren(tx: Tx): Promise<{ ok: true; siren: string } | { ok: false }> {
  const [org] = await tx.select({ siret: organizations.siret, origin: organizations.identitySource }).from(organizations);
  const r = activationSiren({ origin: org?.origin ?? null, siret: org?.siret ?? null });
  return r.ok ? r : { ok: false };
}

export function einvoiceRoutes(app: FastifyInstance, deps: EinvoiceRouteDeps): void {
  const run = <T>(auth: AuthContext, fn: (tx: Tx) => Promise<T>) => withOrgContext<T>(deps.db, ctxOf(auth), fn);
  const callbackLimiter = createRateLimiter({ max: 10, windowMs: 60_000, now: () => deps.now().getTime() });
  const tokenDeps = (platform: EInvoicePlatform): EinvoiceDeps => ({ db: deps.db, platform, tokenKey: deps.tokenKey, now: deps.now });

  app.get("/einvoice/status", { config: ADMIN_ONLY }, async (request) => {
    const dto = await run(authOf(request), async (tx): Promise<EinvoiceStatusDto> => {
      const conn = await getConnection(tx);
      const siren = await orgSiren(tx);
      const live = !!conn && LIVE.includes(conn.state);
      const sirenChanged = !!conn && siren.ok && conn.siren !== siren.siren;
      const blockedReason = !deps.platform ? "INDISPONIBLE" : live ? null : !siren.ok ? "SIRET_A_COMPLETER" : sirenChanged ? "SIRET_CHANGE" : null;
      return {
        state: conn?.state ?? "AUCUN",
        activatedAt: conn?.activatedAt.toISOString() ?? null,
        lastSyncAt: conn?.lastSyncAt?.toISOString() ?? null,
        toReview: await countToReview(tx),
        canActivate: !!deps.platform && !live && siren.ok && !sirenChanged,
        blockedReason,
      };
    });
    return einvoiceStatusSchema.parse(dto);
  });

  app.post("/einvoice/activation", { config: ADMIN_ONLY }, async (request, reply) => {
    const platform = deps.platform;
    if (!platform) return reply.code(409).send({ error: "INDISPONIBLE" });
    const auth = authOf(request);
    const now = deps.now();
    const who = await run(auth, async (tx) => {
      const [u] = await tx.select({ email: users.email }).from(users).where(eq(users.id, auth.userId));
      return { siren: await orgSiren(tx), email: u?.email ?? null };
    });
    if (!who.siren.ok) return reply.code(409).send({ error: "SIRET_A_COMPLETER" });
    if (!who.email) return reply.code(409).send({ error: "EMAIL_A_CONFIRMER" });
    const state = b64url(randomBytes(32));
    const verifier = b64url(randomBytes(32));
    const r = await startActivation(deps.db, ctxOf(auth), {
      siren: who.siren.siren,
      stateHash: sha256Hex(state),
      sealedVerifier: sealToken(verifier, deps.tokenKey, auth.orgId),
      sessionId: auth.sessionId,
      now,
      dayStart: new Date(now.getTime() - DAY_MS),
      globalCap: deps.dailyActivations,
    });
    if (!r.ok) return reply.code(409).send({ error: r.reason });
    const target = platform.authorizeUrl({ state, codeChallenge: b64url(createHash("sha256").update(verifier).digest()), email: who.email, siren: who.siren.siren });
    // Faux fournisseur : adresse relative, servie par cette API.
    const url = target.startsWith("/") ? `${request.protocol}://${request.host}${target}` : target;
    return activationResponseSchema.parse({ url });
  });

  app.get(EINVOICE_CALLBACK_PATH, { config: { access: "public" } }, async (request, reply) => {
    if (!callbackLimiter.hit(request.ip)) return page(reply, 429, "Trop d'essais", "Patientez une minute, puis recommencez depuis Timbak.");
    const platform = deps.platform;
    const q = callbackQuery.safeParse(request.query);
    if (!platform || !q.success) return page(reply, 400, "Ce lien n'est pas valable", AGAIN);
    const now = deps.now();
    // Le lien est consommé dans tous les cas : il ne servira jamais deux fois.
    const link = await consumeActivationLink(deps.db, sha256Hex(q.data.state), now);
    if (!link) return page(reply, 400, "Ce lien n'est plus valable", `Il a déjà servi, a expiré, ou vous vous êtes déconnecté entre-temps. ${AGAIN}`);
    if (q.data.error || !q.data.code) return page(reply, 400, "Activation interrompue", `Rien n'a été activé. ${AGAIN}`);
    const verifier = openToken(link.sealedVerifier, deps.tokenKey, link.orgId);
    if (!verifier) return page(reply, 400, "Ce lien n'est plus valable", AGAIN);

    const tokens = await platform.exchangeCode(q.data.code, verifier);
    if ("error" in tokens) return page(reply, 502, "La plateforme officielle n'a pas répondu", `Rien n'a été activé. ${AGAIN}`);
    const company = await platform.company(tokens);
    if ("error" in company) {
      await platform.revoke(tokens);
      return page(reply, 502, "La plateforme officielle n'a pas répondu", `Rien n'a été activé. ${AGAIN}`);
    }
    if (company.siren !== link.siren) {
      await platform.revoke(tokens);
      return page(reply, 409, "Ce compte correspond à une autre entreprise", `Rien n'a été gardé. Inscrivez sur la plateforme l'entreprise enregistrée dans Timbak. ${AGAIN}`);
    }
    const session = await platform.session(tokens);
    if (!("error" in session) && session.verification === "REFUSEE") {
      await platform.revoke(tokens);
      return page(reply, 403, "La plateforme officielle n'a pas validé votre entreprise", "Rien n'a été activé. Contactez-nous depuis Timbak pour comprendre pourquoi.");
    }
    let state: Exclude<ConnectionState, "DEBRANCHE"> = "EN_VERIFICATION";
    if (!("error" in session) && session.verification === "VERIFIEE") state = await directoryStep(platform, tokens, link.siren, now);

    const ctx: OrgContext = { orgId: link.orgId, userId: link.userId, role: "ADMIN" };
    const saved = await withOrgContext(deps.db, ctx, (tx) =>
      saveConnection(tx, { siren: link.siren, env: platform.env, platformCompanyId: company.id, sealedToken: sealTokens(tokens, deps.tokenKey, link.orgId), state, now }),
    );
    if (saved !== "OK") {
      await platform.revoke(tokens);
      return page(reply, 409, "Ce compte correspond à une autre entreprise", `Rien n'a été gardé. ${AGAIN}`);
    }
    // Première lecture tout de suite (au mieux : sinon la lecture planifiée passera dans 15 minutes).
    await deps.queue?.enqueueSync(link.orgId).catch(() => {});
    return state === "NON_INSCRIT"
      ? page(reply, 200, "Presque fini", "Vos factures arrivent encore sur une autre plateforme. Revenez dans Timbak pour choisir de les recevoir ici.")
      : page(reply, 200, "C'est fait", "Vous pouvez revenir dans Timbak : vos factures fournisseurs y arriveront toutes seules.");
  });

  /** Inscription à l'annuaire : la nôtre, une autre plateforme, ou aucune (on inscrit). Panne → vérifiée plus tard. */
  async function directoryStep(platform: EInvoicePlatform, tokens: PlatformTokens, siren: string, now: Date): Promise<Exclude<ConnectionState, "DEBRANCHE">> {
    const owner = await platform.directoryOwner(tokens, siren);
    if (owner === "NOUS") return "ACTIF";
    if (owner === "AUTRE") return "NON_INSCRIT";
    if (typeof owner === "object") return "EN_VERIFICATION";
    const reg = await platform.registerDirectory(tokens, siren, todayInParis(now));
    return "ok" in reg ? "ACTIF" : "EN_VERIFICATION";
  }

  app.post("/einvoice/directory", { config: ADMIN_ONLY }, async (request, reply) => {
    const platform = deps.platform;
    if (!platform) return reply.code(409).send({ error: "INDISPONIBLE" });
    const auth = authOf(request);
    const conn = await run(auth, (tx) => getConnection(tx));
    if (conn?.state !== "NON_INSCRIT") return reply.code(409).send({ error: "PAS_A_INSCRIRE" });
    const r = await withOrgSyncLock(deps.db, auth.orgId, async () => {
      const t = await freshTokens(tokenDeps(platform), auth.orgId);
      if ("error" in t) return t.error;
      const reg = await platform.registerDirectory(t, conn.siren, todayInParis(deps.now()));
      if ("error" in reg) {
        if (reg.error === "NON_AUTORISE") await markUnauthorized(tokenDeps(platform), auth.orgId, t);
        return reg.error;
      }
      await run(auth, (tx) => setConnectionState(tx, "ACTIF", deps.now()));
      return "OK" as const;
    });
    if (r === "OK") return reply.code(204).send();
    return reply.code(r === "OCCUPE" ? 409 : r === "NON_AUTORISE" ? 409 : 502).send({ error: r === "NON_AUTORISE" ? "A_RECONNECTER" : r === "OCCUPE" ? "OCCUPE" : "PLATEFORME_INDISPONIBLE" });
  });

  app.post("/einvoice/refresh", { config: ADMIN_ONLY }, async (request, reply) => {
    if (!deps.platform || !deps.queue) return reply.code(409).send({ error: "INDISPONIBLE" });
    const auth = authOf(request);
    const r = await run(auth, (tx) => requestSync(tx, deps.now()));
    if (r === "TROP_TOT") return reply.code(429).send({ error: "TROP_TOT" });
    if (r === "AUCUNE") return reply.code(409).send({ error: "AUCUN_BRANCHEMENT" });
    try {
      await deps.queue.enqueueSync(auth.orgId);
    } catch {
      return reply.code(503).send({ error: "FILE_INDISPONIBLE" });
    }
    return reply.code(202).send({ ok: true });
  });

  app.post("/einvoice/disconnect", { config: ADMIN_ONLY }, async (request, reply) => {
    const auth = authOf(request);
    const now = deps.now();
    // Sous le verrou de lecture : aucun jeton renouvelé en même temps ne peut rester actif sans être révoqué.
    const locked = await withOrgSyncLock(deps.db, auth.orgId, async () => {
      const sealed = await run(auth, (tx) => getSealedToken(tx));
      return { sealed, r: await run(auth, (tx) => disconnectConnection(tx, now)) };
    });
    if (locked === "OCCUPE") return reply.code(409).send({ error: "OCCUPE" });
    const { sealed, r } = locked;
    if (r !== "OK") return reply.code(409).send({ error: "AUCUN_BRANCHEMENT" });
    // Au mieux : le jeton est déjà effacé chez nous ; l'inscription à l'annuaire reste chez la plateforme.
    const tokens = sealed ? openTokens(sealed, deps.tokenKey, auth.orgId) : null;
    if (tokens && deps.platform) await deps.platform.revoke(tokens);
    return reply.code(204).send();
  });
}

/**
 * Factures reçues (T2.4 étape 3a, ADR-032) : liste, détail, fichier lisible, et statuts envoyés 5 secondes après le
 * clic ([Annuler]). Dirigeant seulement ; une facture d'une autre entreprise n'existe pas (404). Aucun outil de
 * l'assistant n'y touche (niveau 3).
 */
export function receivedInvoiceRoutes(app: FastifyInstance, deps: EinvoiceRouteDeps): void {
  const run = <T>(auth: AuthContext, fn: (tx: Tx) => Promise<T>) => withOrgContext<T>(deps.db, ctxOf(auth), fn);
  const idParams = z.object({ id: z.string() });

  // « Mes déclarations » (3c, ADR-034). Déclarations = niveau 3 : aucun outil ni brouillon de l'assistant.
  app.get("/einvoice/reports", { config: ADMIN_ONLY }, async (request) => {
    const o = await run(authOf(request), (tx) => reportsOverview(tx, deps.now()));
    return reportsOverviewSchema.parse(o);
  });

  app.post("/einvoice/reports/:id/retry", { config: ADMIN_ONLY }, async (request, reply) => {
    const p = z.object({ id: z.uuid() }).safeParse(request.params);
    if (!p.success) return reply.code(404).send({ error: "INTROUVABLE" });
    const auth = authOf(request);
    const r = await run(auth, (tx) => retryReport(tx, p.data.id, auth.userId));
    if (r === "INTROUVABLE") return reply.code(404).send({ error: r });
    if (r === "PAS_REFUSE") return reply.code(409).send({ error: r });
    // Repart tout de suite (même contenu) ; file absente ou injoignable : la nuit suivante s'en charge.
    await deps.queue?.enqueueReports(auth.orgId).catch(() => undefined);
    return reply.code(204).send();
  });

  app.get("/received-invoices", { config: ADMIN_ONLY }, async (request) => {
    const invoices = await run(authOf(request), (tx) => listReceived(tx));
    return receivedInvoiceListSchema.parse({ invoices });
  });

  app.get("/received-invoices/:id", { config: ADMIN_ONLY }, async (request, reply) => {
    const { id } = idParams.parse(request.params);
    const d = await run(authOf(request), (tx) => getReceived(tx, id));
    if (!d) return reply.code(404).send({ error: "INTROUVABLE" });
    return receivedInvoiceDetailSchema.parse(d);
  });

  app.get("/received-invoices/:id/pdf", { config: ADMIN_ONLY }, async (request, reply) => {
    const { id } = idParams.parse(request.params);
    const f = await run(authOf(request), (tx) => getReceivedFile(tx, id, "LISIBLE"));
    if (!f) return reply.code(404).send({ error: "INTROUVABLE" });
    return reply
      .header("content-type", f.mediaType)
      .header("content-disposition", `inline; filename="facture.${f.mediaType === "application/pdf" ? "pdf" : "xml"}"`)
      .header("cache-control", "no-store")
      .header("x-content-type-options", "nosniff")
      .send(Buffer.from(f.bytes));
  });

  app.post("/received-invoices/:id/status", { config: ADMIN_ONLY }, async (request, reply) => {
    const { id } = idParams.parse(request.params);
    const body = statusRequestBodySchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "DEMANDE_INVALIDE" });
    if (!deps.queue) return reply.code(503).send({ error: "FILE_INDISPONIBLE" });
    const auth = authOf(request);
    const b = body.data;
    const input =
      b.kind === "REFUSEE" ? { kind: b.kind, reasonCode: refusalCode(b.reason), note: b.note ?? null } : b.kind === "PAYEE" ? { kind: b.kind, paidOn: b.paidOn } : { kind: b.kind };
    const now = deps.now();
    const r = await run(auth, (tx) => requestStatus(tx, id, input, now));
    if (!r.ok) return reply.code(r.reason === "INTROUVABLE" ? 404 : 409).send({ error: r.reason });
    try {
      await deps.queue.scheduleStatus(auth.orgId, r.requestId, r.executeAt.getTime() - now.getTime());
    } catch {
      // Sans réveil, rien ne partirait : la demande est retirée tout de suite.
      await run(auth, (tx) => cancelStatusRequest(tx, r.requestId, now));
      return reply.code(503).send({ error: "FILE_INDISPONIBLE" });
    }
    return reply.code(202).send(statusRequestResponseSchema.parse({ requestId: r.requestId, executeAt: r.executeAt.toISOString() }));
  });

  app.post("/received-invoices/:id/status/cancel", { config: ADMIN_ONLY }, async (request, reply) => {
    const { id } = idParams.parse(request.params);
    const auth = authOf(request);
    const r = await run(auth, async (tx) => {
      const reqId = await pendingRequestOf(tx, id);
      return reqId ? { reqId, result: await cancelStatusRequest(tx, reqId, deps.now()) } : null;
    });
    if (!r) return reply.code(409).send({ error: "TROP_TARD" });
    if (r.result !== "OK") return reply.code(409).send({ error: r.result });
    await deps.queue?.unscheduleStatus(r.reqId).catch(() => {});
    return reply.code(204).send();
  });

  app.post("/received-invoices/:id/status/unblock", { config: ADMIN_ONLY }, async (request, reply) => {
    const { id } = idParams.parse(request.params);
    const r = await run(authOf(request), (tx) => unblockStatusRequest(tx, id, deps.now()));
    if (r === "OK") return reply.code(204).send();
    return reply.code(r === "INTROUVABLE" ? 404 : 409).send({ error: r });
  });
}

/** Journaux : l'adresse du retour d'inscription est journalisée sans sa partie `?code=…&state=…`. */
export function redactUrl(url: string): string {
  return url.toLowerCase().startsWith(EINVOICE_CALLBACK_PATH) ? url.split("?")[0]! : url;
}
