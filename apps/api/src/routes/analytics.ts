import { getAnalytics, withOrgContext, type Db, type OrgContext, type Role, type Tx } from "@timbak/db";
import { analyticsDtoSchema, analyticsPeriodQuerySchema, parsePeriod, within, type AnalyticsPeriod } from "@timbak/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { authOf, type AuthContext } from "../auth/plugin.js";
import { analyticsCsv, analyticsPdf } from "../pdf/analytics-export.js";
import { todayFor } from "./tax-data.js";

/**
 * Analyse d'activité (T2.6 étape 1, ADR-036) : chiffres calculés par le code, export pour le comptable. Dirigeant
 * seulement : le salarié reçoit 403 (règle 2, aucune donnée). Période = un mois ou un trimestre civil entier.
 */
export const ANALYTICS_ADMIN_ONLY: { access: "auth"; roles: Role[] } = { access: "auth", roles: ["ADMIN"] };
const ctxOf = (a: AuthContext): OrgContext => ({ orgId: a.orgId, userId: a.userId, role: a.role });

export interface AnalyticsDeps {
  db: Db;
  now: () => Date;
}

/** Période de la requête, ou 400 envoyé. */
export function periodOf(request: FastifyRequest, reply: FastifyReply): AnalyticsPeriod | null {
  const q = analyticsPeriodQuerySchema.safeParse(request.query);
  const p = q.success ? parsePeriod(q.data.from, q.data.to) : null;
  if (!p) void reply.code(400).send({ error: "PERIODE_INVALIDE" });
  return p;
}

export function analyticsRoutes(app: FastifyInstance, deps: AnalyticsDeps): void {
  const run = <T>(auth: AuthContext, fn: (tx: Tx) => Promise<T>) => withOrgContext<T>(deps.db, ctxOf(auth), fn);

  app.get("/analytics", { config: ANALYTICS_ADMIN_ONLY }, async (request, reply) => {
    const p = periodOf(request, reply);
    if (!p) return reply;
    const r = await run(authOf(request), async (tx) => getAnalytics(tx, p, await todayFor(tx, deps.now())));
    return analyticsDtoSchema.parse({ figures: r.figures, profile: { territory: r.profile.territory, isMicro: r.profile.isMicro, chargesVat: r.profile.chargesVat, hasAccountant: r.profile.hasAccountant } });
  });

  for (const format of ["pdf", "csv"] as const) {
    app.get(`/analytics/export.${format}`, { config: ANALYTICS_ADMIN_ONLY }, async (request, reply) => {
      const p = periodOf(request, reply);
      if (!p) return reply;
      const r = await run(authOf(request), async (tx) => getAnalytics(tx, p, await todayFor(tx, deps.now())));
      const e = {
        company: { legalName: r.profile.companyName, siret: r.profile.siret },
        figures: r.figures,
        docs: r.facts.docs.filter((d) => within(d.issuedOn, p)),
        chargesVat: r.profile.chargesVat,
      };
      const key = p.kind === "MOIS" ? p.start.slice(0, 7) : `${p.start.slice(0, 4)}-T${(Number(p.start.slice(5, 7)) + 2) / 3}`;
      const body = format === "pdf" ? Buffer.from(await analyticsPdf(e, deps.now())) : analyticsCsv(e);
      return reply
        .header("content-type", format === "pdf" ? "application/pdf" : "text/csv; charset=utf-8")
        .header("content-disposition", `attachment; filename="analyse-activite-${key}.${format}"`)
        .header("cache-control", "no-store")
        .send(body);
    });
  }
}
