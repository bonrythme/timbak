import { sql } from "drizzle-orm";
import { boolean, check, date, foreignKey, index, integer, jsonb, pgEnum, pgTable, primaryKey, timestamp, uuid } from "drizzle-orm/pg-core";
import { organizations } from "./organizations.js";
import { taxActivityType, territory } from "./tax-rates.js";
import { users } from "./users.js";

export const chargesVat = pgEnum("charges_vat", ["YES", "NO"]);
/** Rythme des déclarations URSSAF du micro-entrepreneur (T2.4, ADR-030). */
export const declarationPeriod = pgEnum("declaration_period", ["MENSUELLE", "TRIMESTRIELLE"]);

/**
 * Confirmations des taux par le dirigeant (T1.1, ADR-020/021). Ajout seulement (déclencheur dans 0004) :
 * la dernière ligne est le réglage en vigueur, les précédentes restent comme historique.
 * `confirmed_rates` garde la liste exacte des taux affichés au moment de la confirmation.
 */
export const organizationTaxSettings = pgTable(
  "organization_tax_settings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    territory: territory("territory").notNull(),
    isMicro: boolean("is_micro").notNull(),
    microActivity: taxActivityType("micro_activity"),
    cfpCategory: taxActivityType("cfp_category"),
    vlOption: boolean("vl_option"),
    /** T2.4 : vide pour un non-micro, et pour une confirmation antérieure (carte « Complétez vos taux »). */
    declarationPeriod: declarationPeriod("declaration_period"),
    /** T2.4 : activité mixte = vente + une activité de services ou libérale. Vide = une seule activité. */
    secondMicroActivity: taxActivityType("second_micro_activity"),
    /** T2.4 étape 3c : rythme de la TVA (chaque mois / trimestre) ; vide en franchise et avant d'être demandé. */
    vatPeriod: declarationPeriod("vat_period"),
    activityStart: date("activity_start", { mode: "string" }),
    chargesVat: chargesVat("charges_vat").notNull(),
    confirmedRates: jsonb("confirmed_rates").notNull(),
    confirmedBy: uuid("confirmed_by").notNull(),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "tax_settings_user_same_org_fk", columns: [t.organizationId, t.confirmedBy], foreignColumns: [users.organizationId, users.id] }),
    check(
      "tax_settings_micro_consistent",
      sql`CASE WHEN ${t.isMicro} THEN ${t.microActivity} IN ('VENTE', 'SERVICES_BIC', 'LIBERAL_BNC', 'LIBERAL_CIPAV') AND ${t.cfpCategory} IN ('ARTISAN', 'COMMERCANT', 'LIBERAL') AND ${t.vlOption} IS NOT NULL
          ELSE ${t.microActivity} IS NULL AND ${t.cfpCategory} IS NULL AND ${t.vlOption} IS NULL END`,
    ),
    check(
      "tax_settings_second_activity",
      sql`(NOT ${t.isMicro} AND ${t.declarationPeriod} IS NULL AND ${t.secondMicroActivity} IS NULL)
          OR (${t.isMicro} AND (${t.secondMicroActivity} IS NULL
            OR (${t.microActivity} = 'VENTE' AND ${t.secondMicroActivity} IN ('SERVICES_BIC', 'LIBERAL_BNC', 'LIBERAL_CIPAV'))
            OR (${t.secondMicroActivity} = 'VENTE' AND ${t.microActivity} IN ('SERVICES_BIC', 'LIBERAL_BNC', 'LIBERAL_CIPAV'))))`,
    ),
    check("tax_settings_vat_period", sql`${t.vatPeriod} IS NULL OR ${t.chargesVat} = 'YES'`),
    check("tax_settings_rates_array", sql`jsonb_typeof(${t.confirmedRates}) = 'array'`),
    index("tax_settings_org_latest_idx").on(t.organizationId, t.confirmedAt.desc()),
  ],
);

/** Mémoire d'entreprise (T1.1) : une ligne par entreprise, écrite par le dirigeant seulement. JSON validé par Zod. */
export const companyMemory = pgTable(
  "company_memory",
  {
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    schemaVersion: integer("schema_version").notNull().default(1),
    data: jsonb("data").notNull(),
    updatedBy: uuid("updated_by").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "company_memory_pk", columns: [t.organizationId] }),
    foreignKey({ name: "company_memory_user_same_org_fk", columns: [t.organizationId, t.updatedBy], foreignColumns: [users.organizationId, users.id] }),
    check("company_memory_object", sql`jsonb_typeof(${t.data}) = 'object'`),
  ],
);
