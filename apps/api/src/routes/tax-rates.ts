import { taxRates, withOrgContext, type Db } from "@timbak/db";
import { applicableRates, taxRateSchema, taxRatesQuerySchema, taxRatesResponseSchema, type TaxRatesResponse } from "@timbak/shared";
import { and, eq, lte } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { authOf } from "../auth/plugin.js";

/** Taux fiscaux en vigueur à une date pour un territoire (T0.3). Réservé au dirigeant. */
export function taxRateRoutes(app: FastifyInstance, deps: { db: Db }): void {
  app.get("/tax-rates", { config: { access: "auth", roles: ["ADMIN"] } }, async (request, reply) => {
    const query = taxRatesQuerySchema.safeParse(request.query);
    if (!query.success) return reply.code(400).send({ error: "DONNEES_INVALIDES" });
    const { territory, date } = query.data;
    const auth = authOf(request);

    const rows = await withOrgContext(deps.db, { orgId: auth.orgId, userId: auth.userId, role: auth.role }, (tx) =>
      tx
        .select({
          tax: taxRates.tax,
          territory: taxRates.territory,
          activityType: taxRates.activityType,
          period: taxRates.period,
          effectiveFrom: taxRates.effectiveFrom,
          rateBp: taxRates.rateBp,
          label: taxRates.label,
          sourceUrl: taxRates.sourceUrl,
          verifiedOn: taxRates.verifiedOn,
        })
        .from(taxRates)
        .where(and(eq(taxRates.territory, territory), lte(taxRates.effectiveFrom, date))),
    );
    // Revalide chaque ligne lue : un taux incohérent en base fait échouer la requête au lieu d'être servi.
    const rates = applicableRates(rows.map((r) => taxRateSchema.parse(r)), territory, date);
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
