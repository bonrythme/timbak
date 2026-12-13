import { redeemPairingCode, requestLoginCode, sessions, signup, verifyLoginCode, withOrgContext, type Db } from "@timbak/db";
import {
  loginRequestSchema,
  loginVerifySchema,
  normalizePairingCode,
  pairRequestSchema,
  signupRequestSchema,
} from "@timbak/shared";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { generateLoginCode, hmacCode } from "../auth/crypto.js";
import { authOf } from "../auth/plugin.js";
import { createRateLimiter } from "../auth/rate-limit.js";
import type { EmailSender } from "../providers/email.js";
import { openSession } from "./session.js";

export const LOGIN_CODE_MINUTES = 10;

export interface AuthRouteDeps {
  db: Db;
  authSecret: string;
  email: EmailSender;
  now: () => Date;
}

export const loginCodeHash = (secret: string, code: string) => hmacCode(secret, `login:${code}`);
export const pairingCodeHash = (secret: string, code: string) => hmacCode(secret, `pair:${code}`);

const ACCEPTED = { ok: true } as const;
const INVALID = { error: "CODE_INVALIDE" } as const;
const BAD_INPUT = { error: "DONNEES_INVALIDES" } as const;

export function authRoutes(app: FastifyInstance, deps: AuthRouteDeps): void {
  const pairLimiter = createRateLimiter({ max: 10, windowMs: 15 * 60_000, now: () => deps.now().getTime() });

  /** Envoie un code si l'email est celui d'un dirigeant actif. Ne dit jamais si c'est le cas. */
  async function issueLoginCode(email: string): Promise<void> {
    const now = deps.now();
    const code = generateLoginCode();
    const { issued } = await requestLoginCode(deps.db, {
      email,
      codeHash: loginCodeHash(deps.authSecret, code),
      expiresAt: new Date(now.getTime() + LOGIN_CODE_MINUTES * 60_000),
      now,
    });
    if (!issued) return;
    try {
      await deps.email.sendLoginCode(email, code);
    } catch (error) {
      app.log.error({ err: error instanceof Error ? error.message : "inconnue" }, "envoi du code de connexion impossible");
    }
  }

  app.post("/auth/signup", { config: { access: "public" } }, async (request, reply) => {
    const body = signupRequestSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send(BAD_INPUT);
    const { created } = await signup(deps.db, {
      orgName: body.data.organizationName,
      displayName: body.data.displayName,
      email: body.data.email,
    });
    if (created) await issueLoginCode(body.data.email);
    return reply.code(202).send(ACCEPTED);
  });

  app.post("/auth/login/request", { config: { access: "public" } }, async (request, reply) => {
    const body = loginRequestSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send(BAD_INPUT);
    await issueLoginCode(body.data.email);
    return reply.code(202).send(ACCEPTED);
  });

  app.post("/auth/login/verify", { config: { access: "public" } }, async (request, reply) => {
    const body = loginVerifySchema.safeParse(request.body);
    if (!body.success) return reply.code(401).send(INVALID);
    const now = deps.now();
    const who = await verifyLoginCode(deps.db, {
      email: body.data.email,
      codeHash: loginCodeHash(deps.authSecret, body.data.code),
      now,
    });
    if (!who) return reply.code(401).send(INVALID);
    return reply.code(200).send(await openSession(deps.db, who, now));
  });

  app.post("/auth/pair", { config: { access: "public" } }, async (request, reply) => {
    if (!pairLimiter.hit(request.ip)) return reply.code(429).send({ error: "TROP_D_ESSAIS" });
    const body = pairRequestSchema.safeParse(request.body);
    const code = body.success ? normalizePairingCode(body.data.code) : null;
    if (!code) return reply.code(401).send(INVALID);
    const now = deps.now();
    const who = await redeemPairingCode(deps.db, { codeHash: pairingCodeHash(deps.authSecret, code), now });
    if (!who) return reply.code(401).send(INVALID);
    return reply.code(200).send(await openSession(deps.db, who, now));
  });

  app.post("/auth/logout", { config: { access: "auth", roles: ["ADMIN", "FIELD"] } }, async (request, reply) => {
    const auth = authOf(request);
    await withOrgContext(deps.db, { orgId: auth.orgId, userId: auth.userId, role: auth.role }, (tx) =>
      tx.update(sessions).set({ revokedAt: deps.now() }).where(eq(sessions.id, auth.sessionId)),
    );
    return reply.code(204).send();
  });
}
