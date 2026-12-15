import { clientOverview, searchAll, withOrgContext, type Db, type OrgContext, type Tx } from "@timbak/db";
import { clientOverviewDtoSchema, OVERVIEW_SECTIONS, parseSearchQuery, searchResultDtoSchema, type Role } from "@timbak/shared";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { authOf, type AuthContext } from "../auth/plugin.js";
import { todayFor } from "./tax-data.js";

/*
 * Classeur (ADR-043) : fiche client et recherche globale. Dirigeant seul (le salarié reçoit 403 avant toute lecture) ;
 * lecture seule sous RLS, filtrée en plus sur l'entreprise dans `@timbak/db`.
 */
const ADMIN_ONLY: { access: "auth"; roles: Role[] } = { access: "auth", roles: ["ADMIN"] };
const ctxOf = (a: AuthContext): OrgContext => ({ orgId: a.orgId, userId: a.userId, role: a.role });
const idParams = z.object({ id: z.uuid() });
const overviewQuery = z.object({ section: z.enum(OVERVIEW_SECTIONS).optional() }).strict();
const searchQuery = z.object({ q: z.string().max(200) }).strict();

export interface ClasseurDeps {
  db: Db;
  now: () => Date;
}

export function classeurRoutes(app: FastifyInstance, deps: ClasseurDeps): void {
  const run = <T>(auth: AuthContext, fn: (tx: Tx) => Promise<T>) => withOrgContext<T>(deps.db, ctxOf(auth), fn, { readOnly: true });

  app.get("/clients/:id/overview", { config: ADMIN_ONLY }, async (request, reply) => {
    const p = idParams.safeParse(request.params);
    if (!p.success) return reply.code(404).send({ error: "INTROUVABLE" });
    const q = overviewQuery.safeParse(request.query);
    if (!q.success) return reply.code(400).send({ error: "DONNEES_INVALIDES" });
    const o = await run(authOf(request), async (tx) => clientOverview(tx, p.data.id, await todayFor(tx, deps.now()), q.data.section));
    return o ? clientOverviewDtoSchema.parse(o) : reply.code(404).send({ error: "INTROUVABLE" });
  });

  app.get("/search", { config: ADMIN_ONLY }, async (request, reply) => {
    const q = searchQuery.safeParse(request.query);
    const parsed = q.success ? parseSearchQuery(q.data.q) : null;
    if (!parsed) return reply.code(400).send({ error: "DONNEES_INVALIDES" });
    return searchResultDtoSchema.parse(await run(authOf(request), (tx) => searchAll(tx, parsed)));
  });
}
