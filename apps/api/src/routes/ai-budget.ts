import { withOrgContext, type Db, type Role } from "@timbak/db";
import { aiBudgetDtoSchema, monthKey } from "@timbak/shared";
import type { FastifyInstance } from "fastify";
import { computeBudget } from "../ai/metered.js";
import { authOf } from "../auth/plugin.js";

/** Budget de l'assistant du mois (T1.3, ADR-011) : dirigeant uniquement ; la base le garantit aussi (RLS entreprise + rôle). */
const ADMIN_ONLY: { access: "auth"; roles: Role[] } = { access: "auth", roles: ["ADMIN"] };

export function aiBudgetRoutes(app: FastifyInstance, deps: { db: Db; now: () => Date }): void {
  app.get("/ai/budget", { config: ADMIN_ONLY }, async (request) => {
    const auth = authOf(request);
    const now = deps.now();
    const b = await withOrgContext(deps.db, { orgId: auth.orgId, userId: auth.userId, role: auth.role }, (tx) => computeBudget(tx, now));
    return aiBudgetDtoSchema.parse({ ...b, month: monthKey(now) });
  });
}
