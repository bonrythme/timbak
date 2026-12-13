import { ACTIVITY_TYPES, ACTIVITY_TYPES_BY_TAX, PERIODS, TAX_KINDS, TERRITORIES } from "@timbak/shared";
import { sql } from "drizzle-orm";
import { check, date, integer, pgEnum, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";

export const taxKind = pgEnum("tax_kind", TAX_KINDS);
export const territory = pgEnum("territory", TERRITORIES);
export const taxPeriod = pgEnum("tax_period", PERIODS);
export const taxActivityType = pgEnum("tax_activity_type", ACTIVITY_TYPES);

const allowedPairs = Object.entries(ACTIVITY_TYPES_BY_TAX)
  .map(([tax, codes]) => `(tax = '${tax}' AND activity_type IN (${codes.map((c) => `'${c}'`).join(", ")}))`)
  .join(" OR ");

/**
 * Table de référence des taux fiscaux (T0.3, ADR-005, ADR-020). Commune à toutes les entreprises :
 * pas d'`organization_id`, lecture seule pour l'API, ajout seulement (déclencheur dans 0003_tax_rates.sql).
 * Taux en vigueur à une date = ligne la plus récente dont `effective_from` ne dépasse pas la date ;
 * `rate_bp` vide = le taux ne s'applique plus.
 */
export const taxRates = pgTable(
  "tax_rates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tax: taxKind("tax").notNull(),
    territory: territory("territory").notNull(),
    activityType: taxActivityType("activity_type").notNull(),
    period: taxPeriod("period").notNull(),
    effectiveFrom: date("effective_from", { mode: "string" }).notNull(),
    /** Points de base : 850 = 8,50 %. */
    rateBp: integer("rate_bp"),
    label: text("label").notNull(),
    sourceUrl: text("source_url").notNull(),
    verifiedOn: date("verified_on", { mode: "string" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("tax_rates_bp_range", sql`${t.rateBp} IS NULL OR ${t.rateBp} BETWEEN 0 AND 10000`),
    check("tax_rates_activity_matches_tax", sql.raw(allowedPairs)),
    check("tax_rates_source_https", sql`${t.sourceUrl} ~ '^https://[^/[:space:]]+\\.[^/[:space:]]+'`),
    check("tax_rates_label_not_blank", sql`btrim(${t.label}) <> ''`),
    // Périodes outre-mer : seulement pour les cotisations URSSAF des DROM hors Mayotte, et obligatoires pour elles.
    check(
      "tax_rates_period_matches",
      sql`(${t.period} <> 'ALL') = (${t.tax} = 'URSSAF_MICRO' AND ${t.territory} IN ('REUNION', 'GUADELOUPE', 'MARTINIQUE', 'GUYANE'))`,
    ),
    unique("tax_rates_version_unique").on(t.tax, t.territory, t.activityType, t.period, t.effectiveFrom),
  ],
);
