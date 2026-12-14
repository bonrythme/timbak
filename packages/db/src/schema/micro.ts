import { sql } from "drizzle-orm";
import { bigint, check, date, integer, foreignKey, index, jsonb, pgEnum, pgTable, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { invoices, lineNature, paymentMethod } from "./invoices.js";
import { organizations } from "./organizations.js";
import { territory } from "./tax-rates.js";
import { users } from "./users.js";

/*
 * Mes chiffres (T2.4 étape 1, ADR-030) : livre des recettes, déclarations URSSAF notées, seuils de référence.
 * Tables d'entreprise : RLS forcée, bonne entreprise ET `ADMIN` ou `SYSTEM` (migration 0014), ajout seulement.
 * `tax_thresholds` : table de référence commune (comme `tax_rates`, ADR-020), lecture seule pour l'API.
 */

const noCtrl = (c: unknown, max: number) => sql`${c} IS NULL OR (char_length(${c}) BETWEEN 1 AND ${sql.raw(String(max))} AND ${c} !~ '[[:cntrl:]]')`;

export const receiptKind = pgEnum("receipt_kind", ["RECETTE", "REMBOURSEMENT"]);
export const thresholdKind = pgEnum("threshold_kind", ["TVA_FRANCHISE_BASE", "TVA_FRANCHISE_MAJORE", "MICRO_PLAFOND"]);
export const thresholdActivity = pgEnum("threshold_activity", ["VENTE", "SERVICES"]);

/**
 * Écritures du livre des recettes qui ne sont pas des paiements de facture : recette sans facture (comptoir,
 * espèces) et remboursement au client (en négatif). Une erreur se corrige par une écriture d'annulation.
 */
export const receiptEntries = pgTable(
  "receipt_entries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    kind: receiptKind("kind").notNull(),
    receivedOn: date("received_on", { mode: "string" }).notNull(),
    amountCents: bigint("amount_cents", { mode: "number" }).notNull(),
    method: paymentMethod("method").notNull(),
    nature: lineNature("nature").notNull(),
    clientLabel: text("client_label"),
    invoiceId: uuid("invoice_id"),
    reference: text("reference"),
    cancelsEntryId: uuid("cancels_entry_id"),
    /** T2.4 étape 3c (ADR-034) : taux de TVA d'une recette sans facture d'une entreprise qui facture la TVA. */
    vatBp: integer("vat_bp"),
    createdBy: uuid("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("receipt_entries_org_id_uq").on(t.organizationId, t.id),
    uniqueIndex("receipt_entries_cancels_uq").on(t.cancelsEntryId),
    foreignKey({ name: "receipt_entries_invoice_same_org_fk", columns: [t.organizationId, t.invoiceId], foreignColumns: [invoices.organizationId, invoices.id] }),
    foreignKey({ name: "receipt_entries_cancels_same_org_fk", columns: [t.organizationId, t.cancelsEntryId], foreignColumns: [t.organizationId, t.id] }),
    foreignKey({ name: "receipt_entries_creator_same_org_fk", columns: [t.organizationId, t.createdBy], foreignColumns: [users.organizationId, users.id] }),
    check("receipt_entries_vat", sql`${t.vatBp} IS NULL OR ${t.vatBp} BETWEEN 0 AND 10000`),
    check("receipt_entries_amount", sql`${t.amountCents} BETWEEN 1 AND 10000000000`),
    check("receipt_entries_texts", sql`(${noCtrl(t.clientLabel, 120)}) AND (${noCtrl(t.reference, 60)})`),
    // Un remboursement renvoie toujours à une facture ; une recette sans facture n'en a pas.
    check("receipt_entries_invoice", sql`(${t.kind} = 'REMBOURSEMENT') = (${t.invoiceId} IS NOT NULL)`),
    index("receipt_entries_org_date_idx").on(t.organizationId, t.receivedOn),
  ],
);

/** « J'ai déclaré » : période et chiffres recalculés par le serveur, figés au moment du clic. Une par période. */
export const urssafDeclarations = pgTable(
  "urssaf_declarations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    periodStart: date("period_start", { mode: "string" }).notNull(),
    periodEnd: date("period_end", { mode: "string" }).notNull(),
    declaredOn: date("declared_on", { mode: "string" }).notNull(),
    figures: jsonb("figures").notNull(),
    createdBy: uuid("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("urssaf_declarations_period_uq").on(t.organizationId, t.periodStart),
    // T2.4 étape 2 (migration 0015) : cible des pointages « URSSAF payée », même entreprise.
    uniqueIndex("urssaf_declarations_org_id_uq").on(t.organizationId, t.id),
    foreignKey({ name: "urssaf_declarations_creator_same_org_fk", columns: [t.organizationId, t.createdBy], foreignColumns: [users.organizationId, users.id] }),
    check("urssaf_declarations_period", sql`${t.periodEnd} >= ${t.periodStart} AND ${t.declaredOn} >= ${t.periodStart}`),
    check("urssaf_declarations_figures", sql`jsonb_typeof(${t.figures}) = 'object'`),
  ],
);

/**
 * Seuils publics (franchise de TVA, plafond micro) par territoire, activité et date d'effet. Référence commune,
 * lecture seule pour l'API, ajout seulement ; chaque ligne porte sa source et sa date de vérification.
 */
export const taxThresholds = pgTable(
  "tax_thresholds",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: thresholdKind("kind").notNull(),
    territory: territory("territory").notNull(),
    activity: thresholdActivity("activity").notNull(),
    effectiveFrom: date("effective_from", { mode: "string" }).notNull(),
    amountCents: bigint("amount_cents", { mode: "number" }).notNull(),
    label: text("label").notNull(),
    sourceUrl: text("source_url").notNull(),
    verifiedOn: date("verified_on", { mode: "string" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("tax_thresholds_version_unique").on(t.kind, t.territory, t.activity, t.effectiveFrom),
    check("tax_thresholds_amount", sql`${t.amountCents} > 0`),
    check("tax_thresholds_source_https", sql`${t.sourceUrl} ~ '^https://[^/[:space:]]+\\.[^/[:space:]]+'`),
    check("tax_thresholds_label_not_blank", sql`btrim(${t.label}) <> ''`),
  ],
);
