import { createHash, timingSafeEqual } from "node:crypto";
import { getInboundAddress, listInboundSenders, renewInboundAddress, replaceInboundSenders, revokeInboundAddress, withOrgContext, type Db, type OrgContext, type Role, type Tx } from "@timbak/db";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { authOf, type AuthContext } from "../auth/plugin.js";
import type { InboundConfig } from "../config.js";
import { openToken, sealToken } from "../crypto/seal.js";
import { parseInboundPayload } from "../providers/brevo.js";
import { inboundAddress, inboundTokenHash, newInboundToken } from "../requests/inbound-address.js";
import { isContentRefusal, receiveInbound } from "../requests/inbound-receive.js";
import type { RequestEnqueue } from "../requests/jobs.js";

/*
 * Adresse de transfert des emails (T4.1 PR 2b, ADR-045). Côté dirigeant : son adresse (réaffichée depuis la copie
 * chiffrée), nouvelle adresse, adresse coupée, 3 adresses qui peuvent lui transférer. Côté Brevo :
 * `POST /webhooks/brevo/inbound`, jeton vérifié **avant** de lire le corps ; un email valide n'est jamais perdu
 * (429 sur panne, le seul code que Brevo réessaie ; 200 partout ailleurs).
 */
export const INBOUND_WEBHOOK_PATH = "/webhooks/brevo/inbound";
export const INBOUND_BODY_LIMIT = 10 * 1024 * 1024;
const ADMIN_ONLY: { access: "auth"; roles: Role[] } = { access: "auth", roles: ["ADMIN"] };
const PUBLIC = { access: "public" as const };
const ctxOf = (a: AuthContext): OrgContext => ({ orgId: a.orgId, userId: a.userId, role: a.role });
const sendersSchema = z.object({ senders: z.array(z.email().max(254)).max(3) }).strict();

export interface InboundDeps {
  db: Db;
  now: () => Date;
  inbound: InboundConfig | null;
  requestEnqueue?: RequestEnqueue | null;
}

/**
 * Jeton de Brevo : `Authorization: Bearer <jeton>` (réglage `auth` du webhook) ou, en repli, identifiants dans
 * l'adresse du webhook (`Authorization: Basic`, mot de passe = jeton). Comparaison à temps constant sur les empreintes.
 */
export function inboundAuthorized(header: string | undefined, token: Buffer): boolean {
  if (!header) return false;
  let given: string | null = null;
  const bearer = /^Bearer\s+(\S+)$/i.exec(header);
  if (bearer) given = bearer[1]!;
  const basic = /^Basic\s+([A-Za-z0-9+/=]+)$/i.exec(header);
  if (basic) {
    const decoded = Buffer.from(basic[1]!, "base64").toString("utf8");
    const colon = decoded.indexOf(":");
    if (colon >= 0) given = decoded.slice(colon + 1);
  }
  if (given === null) return false;
  const a = createHash("sha256").update(given, "utf8").digest();
  const b = createHash("sha256").update(token).digest();
  return timingSafeEqual(a, b);
}

export function inboundRoutes(app: FastifyInstance, deps: InboundDeps): void {
  const cfg = deps.inbound;
  const run = <T>(a: AuthContext, fn: (tx: Tx) => Promise<T>) => withOrgContext(deps.db, ctxOf(a), fn);

  async function view(tx: Tx, orgId: string) {
    const cur = await getInboundAddress(tx);
    const token = cfg && cur && !cur.revokedAt ? openToken(cur.sealed, cfg.addressKey, orgId) : null;
    return { available: cfg !== null, address: cfg && token ? inboundAddress(token, cfg.domain) : null, senders: await listInboundSenders(tx) };
  }

  app.get("/requests/inbound", { config: ADMIN_ONLY }, async (request) => {
    const a = authOf(request);
    return run(a, (tx) => view(tx, a.orgId));
  });

  app.post("/requests/inbound/renew", { config: ADMIN_ONLY }, async (request, reply) => {
    const a = authOf(request);
    if (!cfg) return reply.code(409).send({ error: "ADRESSE_INDISPONIBLE" });
    const token = newInboundToken();
    const r = await run(a, async (tx) => {
      await renewInboundAddress(tx, inboundTokenHash(token), sealToken(token, cfg.addressKey, a.orgId), deps.now());
      return view(tx, a.orgId);
    });
    return reply.code(201).send(r);
  });

  app.post("/requests/inbound/revoke", { config: ADMIN_ONLY }, async (request) => {
    const a = authOf(request);
    return run(a, async (tx) => {
      await revokeInboundAddress(tx, deps.now());
      return view(tx, a.orgId);
    });
  });

  app.put("/requests/inbound/senders", { config: ADMIN_ONLY }, async (request, reply) => {
    const a = authOf(request);
    const body = sendersSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "DONNEES_INVALIDES" });
    return run(a, async (tx) => {
      await replaceInboundSenders(tx, body.data.senders);
      return view(tx, a.orgId);
    });
  });

  // ——— Brevo ———

  app.post(
    INBOUND_WEBHOOK_PATH,
    {
      config: PUBLIC,
      bodyLimit: INBOUND_BODY_LIMIT,
      // Avant toute lecture du corps : jeton faux ou absent → 401 (Brevo ne réessaie pas, rien n'est lu).
      onRequest: async (request: FastifyRequest, reply) => {
        if (!cfg || !inboundAuthorized(request.headers.authorization, cfg.webhookToken)) return reply.code(401).send({ error: "NON_AUTORISE" });
      },
    },
    async (request, reply) => {
      if (!cfg) return reply.code(401).send({ error: "NON_AUTORISE" });
      const items = parseInboundPayload(request.body);
      const log = (event: string, fields: Record<string, unknown>) => request.log.info({ event, ...fields }, "email reçu");
      // Chaque email à part : un email refusé pour son contenu n'empêche pas les suivants d'arriver.
      let retry = false;
      for (const item of items) {
        try {
          await receiveInbound({ db: deps.db, now: deps.now, domain: cfg.domain, enqueue: deps.requestEnqueue ?? undefined, log }, item);
        } catch (e) {
          if (isContentRefusal(e)) {
            request.log.warn({ code: "CONTENU_REFUSE" }, "email reçu : contenu refusé par la base");
            continue;
          }
          // Panne passagère (base) : 429, que Brevo réessaie ; les emails déjà écrits sont reconnus par leur MessageId.
          request.log.error({ errorName: e instanceof Error ? e.name : "inconnue" }, "email reçu : écriture impossible");
          retry = true;
        }
      }
      return retry ? reply.code(429).send({ error: "REESSAYER" }) : reply.code(200).send({ ok: true });
    },
  );
}
