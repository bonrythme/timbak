import { withOrgContext, type Db } from "@timbak/db";
import { applicableRates, taxRatesQuerySchema, taxRatesResponseSchema, type TaxRatesResponse } from "@timbak/shared";
import type { FastifyInstance } from "fastify";
import { authOf } from "../auth/plugin.js";
import { loadRates } from "./tax-data.js";

/** Taux fiscaux en vigueur à une date pour un territoire (T0.3). Réservé au dirigeant. */
export function taxRateRoutes(app: FastifyInstance, deps: { db: Db }): void {
  app.get("/tax-rates", { config: { access: "auth", roles: ["ADMIN"] } }, async (request, reply) => {
    const query = taxRatesQuerySchema.safeParse(request.query);
    if (!query.success) return reply.code(400).send({ error: "DONNEES_INVALIDES" });
    const { territory, date } = query.data;
    const auth = authOf(request);

    const rows = await withOrgContext(deps.db, { orgId: auth.orgId, userId: auth.userId, role: auth.role }, (tx) => loadRates(tx, territory, date));
    const rates = applicableRates(rows, territory, date);
    const body: TaxRatesResponse = {
      territory,
      date,
      rates: rates.map((r) => ({
        tax: r.tax,
        activityType: r.activityType,
        period: r.period,
        rateBp: r.rateBp!,
        effectiveFrom: r.effectiveFrom,
        label: r.label,
        sourceUrl: r.sourceUrl,
        verifiedOn: r.verifiedOn,
      })),
    };
    return taxRatesResponseSchema.parse(body);
  });
}
