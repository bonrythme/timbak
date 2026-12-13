import { pairingCodes, sessions, users, withOrgContext, type Db, type OrgContext, type Role, type Tx } from "@timbak/db";
import { createFieldUserSchema, formatPairingCode, type PairingCodeResponse, type TeamMember } from "@timbak/shared";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { FastifyInstance, FastifyReply } from "fastify";
import { generatePairingCode } from "../auth/crypto.js";
import { authOf, type AuthContext } from "../auth/plugin.js";
import { pairingCodeHash } from "./auth.js";

export const PAIRING_CODE_HOURS = 24;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ADMIN_ONLY: { access: "auth"; roles: Role[] } = { access: "auth", roles: ["ADMIN"] };

interface TeamDeps {
  db: Db;
  authSecret: string;
  now: () => Date;
}

const ctxOf = (a: AuthContext): OrgContext => ({ orgId: a.orgId, userId: a.userId, role: a.role });
const notFound = (reply: FastifyReply) => reply.code(404).send({ error: "INTROUVABLE" });

export function teamRoutes(app: FastifyInstance, deps: TeamDeps): void {
  /** Remplace les codes d'accès en cours de ce salarié par un nouveau, valable 24 h. */
  async function issuePairingCode(tx: Tx, auth: AuthContext, userId: string): Promise<PairingCodeResponse> {
    const now = deps.now();
    const expiresAt = new Date(now.getTime() + PAIRING_CODE_HOURS * 3600_000);
    await tx.update(pairingCodes).set({ consumedAt: now }).where(and(eq(pairingCodes.userId, userId), isNull(pairingCodes.consumedAt)));
    // Collision d'empreinte quasi impossible (31^8 codes) : en ce cas, on retire un code.
    for (let attempt = 0; attempt < 3; attempt++) {
      const code = generatePairingCode();
      const inserted = await tx
        .insert(pairingCodes)
        .values({ organizationId: auth.orgId, userId, codeHash: pairingCodeHash(deps.authSecret, code), expiresAt, createdBy: auth.userId })
        .onConflictDoNothing({ target: pairingCodes.codeHash })
        .returning({ id: pairingCodes.id });
      if (inserted.length > 0) return { userId, code: formatPairingCode(code), expiresAt: expiresAt.toISOString() };
    }
    throw new Error("Impossible de générer un code d'accès unique.");
  }

  app.get("/team", { config: ADMIN_ONLY }, async (request) => {
    const auth = authOf(request);
    const now = deps.now();
    return withOrgContext(deps.db, ctxOf(auth), async (tx): Promise<TeamMember[]> => {
      const rows = await tx
        .select({
          id: users.id,
          displayName: users.displayName,
          role: users.role,
          status: users.status,
          // Noms de colonnes écrits en entier : la sous-requête doit viser users.id de la requête principale.
          hasActiveSession: sql<boolean>`exists (
            select 1 from sessions s
            where s.user_id = "users"."id" and s.revoked_at is null and s.expires_at > ${now.toISOString()}::timestamptz
          )`,
        })
        .from(users)
        .orderBy(asc(users.createdAt));
      return rows;
    });
  });

  app.post("/team/field-users", { config: ADMIN_ONLY }, async (request, reply) => {
    const auth = authOf(request);
    const body = createFieldUserSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "DONNEES_INVALIDES" });
    const result = await withOrgContext(deps.db, ctxOf(auth), async (tx) => {
      const [user] = await tx
        .insert(users)
        .values({ organizationId: auth.orgId, displayName: body.data.displayName, role: "FIELD" })
        .returning({ id: users.id });
      if (!user) throw new Error("Salarié non créé.");
      return issuePairingCode(tx, auth, user.id);
    });
    return reply.code(201).send(result);
  });

  app.post<{ Params: { userId: string } }>("/team/:userId/pairing-code", { config: ADMIN_ONLY }, async (request, reply) => {
    const auth = authOf(request);
    const { userId } = request.params;
    if (!UUID.test(userId)) return notFound(reply);
    if (userId === auth.userId) return reply.code(409).send({ error: "IMPOSSIBLE_SUR_SOI" });
    const result = await withOrgContext(deps.db, ctxOf(auth), async (tx) => {
      const [target] = await tx.select().from(users).where(and(eq(users.id, userId), eq(users.role, "FIELD"), eq(users.status, "ACTIVE")));
      return target ? issuePairingCode(tx, auth, userId) : null;
    });
    return result ? reply.code(201).send(result) : notFound(reply);
  });

  app.post<{ Params: { userId: string } }>("/team/:userId/disable", { config: ADMIN_ONLY }, async (request, reply) => {
    const auth = authOf(request);
    const { userId } = request.params;
    if (!UUID.test(userId)) return notFound(reply);
    if (userId === auth.userId) return reply.code(409).send({ error: "IMPOSSIBLE_SUR_SOI" });
    const now = deps.now();
    const found = await withOrgContext(deps.db, ctxOf(auth), async (tx) => {
      const updated = await tx
        .update(users)
        .set({ status: "DISABLED", disabledAt: now })
        .where(and(eq(users.id, userId), eq(users.role, "FIELD")))
        .returning({ id: users.id });
      if (updated.length === 0) return false;
      await tx.update(sessions).set({ revokedAt: now }).where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));
      await tx.update(pairingCodes).set({ consumedAt: now }).where(and(eq(pairingCodes.userId, userId), isNull(pairingCodes.consumedAt)));
      return true;
    });
    return found ? reply.code(204).send() : notFound(reply);
  });
}

