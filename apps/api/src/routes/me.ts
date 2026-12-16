import { orgTerritory, organizations, users, withOrgContext, type Db } from "@timbak/db";
import { meAdminSchema, meFieldSchema, timeZoneOf, type Territory } from "@timbak/shared";
import { eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { authOf } from "../auth/plugin.js";

export function meRoutes(app: FastifyInstance, deps: { db: Db }): void {
  app.get("/me", { config: { access: "auth", roles: ["ADMIN", "FIELD"] } }, async (request, reply) => {
    const auth = authOf(request);
    const row = await withOrgContext(deps.db, { orgId: auth.orgId, userId: auth.userId, role: auth.role }, async (tx) => {
      if (auth.role === "FIELD") {
        // Le salarié ne lit pas `organizations` (ADR-038) : sa fiche, et le nom de l'entreprise par la fonction dédiée,
        // qui donne aussi le territoire de la dernière confirmation (T4.3 1c, ADR-049) ; seul son fuseau sort.
        const [user] = await tx.select().from(users).where(eq(users.id, auth.userId));
        const [org] = await tx.execute<{ name: string; trade_pack: string | null; territory: Territory | null }>(
          sql`select name, trade_pack, territory from field_private.org_profile()`,
        );
        return user && org ? { user, organization: { name: org.name, tradePack: org.trade_pack, timeZone: timeZoneOf(org.territory) } } : undefined;
      }
      const [r] = await tx
        .select({ user: users, organization: organizations })
        .from(users)
        .innerJoin(organizations, eq(organizations.id, users.organizationId))
        .where(eq(users.id, auth.userId));
      return r ? { ...r, organization: { ...r.organization, timeZone: timeZoneOf(await orgTerritory(tx)) } } : undefined;
    });
    if (!row) return reply.code(401).send({ error: "NON_CONNECTE" });
    // Schémas de sortie distincts : le serveur retire tout ce que le salarié ne doit pas recevoir.
    const data = { role: row.user.role, user: row.user, organization: row.organization, serverTime: new Date().toISOString() };
    return row.user.role === "ADMIN" ? meAdminSchema.parse(data) : meFieldSchema.parse(data);
  });
}
