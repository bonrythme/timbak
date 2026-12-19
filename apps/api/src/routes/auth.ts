import { redeemPairingCode, requestLoginCode, sessions, signup, verifyLoginCode, withOrgContext, type Db } from "@timbak/db";
import {
  loginRequestSchema,
  loginVerifySchema,
  normalizeEmail,
  normalizePairingCode,
  pairRequestSchema,
  signupRequestSchema,
} from "@timbak/shared";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { generateLoginCode, hmacCode } from "../auth/crypto.js";
import { createBlockList, isSuspended, SUSPENDED, type BlockList } from "../auth/blocked.js";
import { authOf } from "../auth/plugin.js";
import { createRateLimiter } from "../auth/rate-limit.js";
import type { EmailSender } from "../providers/email.js";
import { reviewDemoActive, type ReviewDemo } from "../config.js";
import { openSession } from "./session.js";

export const LOGIN_CODE_MINUTES = 10;

export interface AuthRouteDeps {
  db: Db;
  authSecret: string;
  email: EmailSender;
  now: () => Date;
  /** Compte de démonstration pour la relecture d'Apple (ADR-049) : `null` = désactivé. */
  reviewDemo?: ReviewDemo | null;
  /** Accès suspendus (`BLOCKED_EMAILS`) : connexion refusée en 403. */
  blocked?: BlockList;
  /** Alerte d'inscription (`ADMIN_NOTIFY_EMAIL`) : `null` = aucune. */
  adminNotifyEmail?: string | null;
}

export const loginCodeHash = (secret: string, code: string) => hmacCode(secret, `login:${code}`);
export const pairingCodeHash = (secret: string, code: string) => hmacCode(secret, `pair:${code}`);

const ACCEPTED = { ok: true } as const;
const INVALID = { error: "CODE_INVALIDE" } as const;
const BAD_INPUT = { error: "DONNEES_INVALIDES" } as const;

export function authRoutes(app: FastifyInstance, deps: AuthRouteDeps): void {
  const clock = () => deps.now().getTime();
  const pairLimiter = createRateLimiter({ max: 10, windowMs: 15 * 60_000, now: clock });
  // Par adresse réseau, en plus des plafonds par compte tenus en base (3 / 15 min, 10 / 24 h, 5 essais par code).
  const requestLimiter = createRateLimiter({ max: 20, windowMs: 15 * 60_000, now: clock });
  const verifyLimiter = createRateLimiter({ max: 20, windowMs: 15 * 60_000, now: clock });
  const TOO_MANY = { error: "TROP_D_ESSAIS" } as const;
  const blocked = deps.blocked ?? createBlockList();
  const notifyTo = deps.adminNotifyEmail ?? null;

  /**
   * Alerte d'inscription : part après la réponse et ne peut jamais faire échouer l'inscription
   * (toute erreur est seulement écrite dans le journal, sans le contenu du message).
   */
  function notifySignupInBackground(s: { orgName: string; displayName: string; email: string; at: Date }): void {
    if (!notifyTo) return;
    const to = notifyTo;
    void (async () => {
      try {
        const result = await deps.email.sendEmail({ to, subject: "Timbak : nouveau compte dirigeant", text: signupNoticeText(s) });
        if (!result.ok) app.log.error({ outcome: result.outcome }, "alerte d'inscription non envoyée");
      } catch (error: unknown) {
        app.log.error({ err: error instanceof Error ? error.name : "inconnue" }, "alerte d'inscription non envoyée");
      }
    })();
  }

  /**
   * Envoie un code si l'email est celui d'un dirigeant actif. Ne dit jamais si c'est le cas :
   * l'envoi part après la réponse, pour que le délai de réponse ne trahisse pas l'existence du compte.
   */
  function issueLoginCodeInBackground(email: string): void {
    void issueLoginCode(email).catch((error: unknown) => {
      app.log.error({ err: error instanceof Error ? error.name : "inconnue" }, "envoi du code de connexion impossible");
    });
  }

  const demo = deps.reviewDemo ?? null;
  if (demo) {
    if (reviewDemoActive(demo, deps.now())) {
      app.log.warn(`compte de démonstration actif jusqu'au ${demo.until} inclus (REVIEW_DEMO_*) : à couper dès la relecture d'Apple passée`);
    } else {
      app.log.warn(`compte de démonstration expiré depuis le ${demo.until} : code fixe refusé, vider les variables REVIEW_DEMO_*`);
    }
  }

  async function issueLoginCode(email: string): Promise<void> {
    const now = deps.now();
    // Seule l'adresse de démonstration reçoit le code fixe, et seulement jusqu'à sa date de fin ; il passe ensuite par la même vérification que les autres.
    const code = demo && reviewDemoActive(demo, now) && normalizeEmail(email) === demo.email ? demo.code : generateLoginCode();
    const { issued } = await requestLoginCode(deps.db, {
      email,
      codeHash: loginCodeHash(deps.authSecret, code),
      expiresAt: new Date(now.getTime() + LOGIN_CODE_MINUTES * 60_000),
      now,
    });
    if (issued) await deps.email.sendLoginCode(email, code);
  }

  app.post("/auth/signup", { config: { access: "public" } }, async (request, reply) => {
    if (!requestLimiter.hit(request.ip)) return reply.code(429).send(TOO_MANY);
    const body = signupRequestSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send(BAD_INPUT);
    if (blocked.has(body.data.email)) return reply.code(403).send(SUSPENDED);
    // Compte existant : rien n'est modifié, mais un code part quand même (le dirigeant qui recommence
    // son inscription peut se connecter, et la réponse reste identique dans les deux cas).
    const { created } = await signup(deps.db, { orgName: body.data.organizationName, displayName: body.data.displayName, email: body.data.email });
    if (created) notifySignupInBackground({ orgName: body.data.organizationName, displayName: body.data.displayName, email: normalizeEmail(body.data.email), at: deps.now() });
    issueLoginCodeInBackground(body.data.email);
    return reply.code(202).send(ACCEPTED);
  });

  app.post("/auth/login/request", { config: { access: "public" } }, async (request, reply) => {
    if (!requestLimiter.hit(request.ip)) return reply.code(429).send(TOO_MANY);
    const body = loginRequestSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send(BAD_INPUT);
    if (blocked.has(body.data.email)) return reply.code(403).send(SUSPENDED);
    issueLoginCodeInBackground(body.data.email);
    return reply.code(202).send(ACCEPTED);
  });

  app.post("/auth/login/verify", { config: { access: "public" } }, async (request, reply) => {
    if (!verifyLimiter.hit(request.ip)) return reply.code(429).send(TOO_MANY);
    const body = loginVerifySchema.safeParse(request.body);
    if (!body.success) return reply.code(401).send(INVALID);
    if (blocked.has(body.data.email)) return reply.code(403).send(SUSPENDED);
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
    if (!pairLimiter.hit(request.ip)) return reply.code(429).send(TOO_MANY);
    const body = pairRequestSchema.safeParse(request.body);
    const code = body.success ? normalizePairingCode(body.data.code) : null;
    if (!code) return reply.code(401).send(INVALID);
    const now = deps.now();
    const who = await redeemPairingCode(deps.db, { codeHash: pairingCodeHash(deps.authSecret, code), now });
    if (!who) return reply.code(401).send(INVALID);
    // Un code d'accès ne sert qu'aux salariés ; ceux qui ont un email suspendu n'ouvrent pas de session.
    if (await isSuspended(deps.db, blocked, { ...who, role: "FIELD" })) return reply.code(403).send(SUSPENDED);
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

/** Texte de l'alerte d'inscription : données saisies par le dirigeant, envoyées en texte brut (échappées en HTML). */
export function signupNoticeText(s: { orgName: string; displayName: string; email: string; at: Date }): string {
  const paris = s.at.toLocaleString("fr-FR", { timeZone: "Europe/Paris", dateStyle: "long", timeStyle: "short" });
  const reunion = s.at.toLocaleString("fr-FR", { timeZone: "Indian/Reunion", timeStyle: "short" });
  return [
    "Un nouveau compte dirigeant vient d'être créé sur Timbak.",
    "",
    `Entreprise : ${s.orgName}`,
    `Dirigeant : ${s.displayName}`,
    `Email : ${s.email}`,
    `Date : ${paris} (heure de Paris), ${reunion} à La Réunion`,
    "",
    "Pour suspendre cet accès : ajouter l'email à BLOCKED_EMAILS dans Coolify, puis redéployer l'API.",
  ].join("\n");
}
