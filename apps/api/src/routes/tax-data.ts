import { orgToday, taxRates, type Tx } from "@timbak/db";
import { taxRateSchema, type TaxRate, type Territory } from "@timbak/shared";
import { and, eq, lte } from "drizzle-orm";

/** Lignes de `tax_rates` d'un territoire jusqu'à une date, revalidées : un taux incohérent fait échouer la requête. */
export async function loadRates(tx: Tx, territory: Territory, date: string): Promise<TaxRate[]> {
  const rows = await tx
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
    .where(and(eq(taxRates.territory, territory), lte(taxRates.effectiveFrom, date)));
  return rows.map((r) => taxRateSchema.parse(r));
}

/** Date du jour (AAAA-MM-JJ) à Paris : fuseau de référence des taux en vigueur. */
export function todayInParis(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** Date du jour (AAAA-MM-JJ) à l'heure locale du territoire confirmé (`FR_METRO` à défaut) : devis et factures (ADR-028). */
export function todayFor(tx: Tx, now: Date): Promise<string> {
  return orgToday(tx, now);
}
