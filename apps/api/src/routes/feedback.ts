import { organizations, users, withOrgContext, type Db } from "@timbak/db";
import { FEEDBACK_LIMITS, feedbackEmail, feedbackInputSchema } from "@timbak/shared";
import { eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { authOf } from "../auth/plugin.js";
import { createBoundedRateLimiter } from "../auth/rate-limit.js";
import type { EmailSender } from "../providers/email.js";

export interface FeedbackDeps {
  db: Db;
  email: EmailSender;
  /** Adresse qui reçoit les retours (`FEEDBACK_TO_EMAIL`) ; null = indisponible. */
  to: string | null;
  now: () => Date;
}

/**
 * « Faire un retour » (pilotes, 18/12) : un email à l'équipe Timbak par le module d'envoi habituel ; rien n'est écrit
 * en base. Le compte et l'entreprise viennent de la session (jamais du corps), l'adresse du compte sert de réponse.
 * Anti-abus : 5 retours par heure et 20 par jour pour un même compte, 30 par jour pour une entreprise (mémoire de
 * l'API, une seule instance en V1). Un envoi raté compte aussi : le message de l'écran reste « réessayez plus tard ».
 */
export function feedbackRoutes(app: FastifyInstance, deps: FeedbackDeps): void {
  const now = () => deps.now().getTime();
  // Bornés : un compte qui insiste ne fait pas grossir la mémoire. Par compte, et par entreprise (un dirigeant peut
  // créer des salariés à volonté).
  const perHour = createBoundedRateLimiter({ max: FEEDBACK_LIMITS.perHour, windowMs: 60 * 60_000, maxKeys: 10_000, now });
  const perDay = createBoundedRateLimiter({ max: FEEDBACK_LIMITS.perDay, windowMs: 24 * 60 * 60_000, maxKeys: 10_000, now });
  const orgPerDay = createBoundedRateLimiter({ max: FEEDBACK_LIMITS.orgPerDay, windowMs: 24 * 60 * 60_000, maxKeys: 10_000, now });

  app.post("/feedback", { config: { access: "auth", roles: ["ADMIN", "FIELD"] }, bodyLimit: 16 * 1024 }, async (request, reply) => {
    const auth = authOf(request);
    const parsed = feedbackInputSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "DONNEES_INVALIDES" });
    if (!deps.to) return reply.code(503).send({ error: "RETOUR_INDISPONIBLE" });
    // Les deux limites comptent chaque essai : on vérifie l'heure d'abord pour ne pas user le quota du jour en rafale.
    if (!perHour.hit(auth.userId) || !perDay.hit(auth.userId) || !orgPerDay.hit(auth.orgId)) return reply.code(429).send({ error: "TROP_DE_RETOURS" });

    const who = await withOrgContext(deps.db, { orgId: auth.orgId, userId: auth.userId, role: auth.role }, async (tx) => {
      const [user] = await tx.select({ displayName: users.displayName, email: users.email }).from(users).where(eq(users.id, auth.userId));
      if (auth.role === "FIELD") {
        // Le salarié ne lit pas `organizations` (ADR-038) : nom de l'entreprise par la fonction dédiée.
        const [org] = await tx.execute<{ name: string }>(sql`select name from field_private.org_profile()`);
        return user && org ? { user, orgName: org.name } : undefined;
      }
      const [org] = await tx.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, auth.orgId));
      return user && org ? { user, orgName: org.name } : undefined;
    });
    if (!who) return reply.code(401).send({ error: "NON_CONNECTE" });

    const { subject, text } = feedbackEmail(parsed.data, {
      userName: who.user.displayName,
      userEmail: who.user.email,
      role: auth.role,
      organizationName: who.orgName,
      sentAt: deps.now(),
    });
    const sent = await deps.email.sendEmail({ to: deps.to, subject, text, fromName: "Timbak pilotes", replyTo: who.user.email ?? undefined });
    if (!sent.ok) {
      request.log.warn({ outcome: sent.outcome }, "retour pilote non envoyé");
      return reply.code(502).send({ error: "ENVOI_IMPOSSIBLE" });
    }
    return { ok: true as const };
  });
}
