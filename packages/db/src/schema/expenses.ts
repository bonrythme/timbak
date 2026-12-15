import { sql } from "drizzle-orm";
import { bigint, check, date, foreignKey, index, integer, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { bankLines } from "./bank.js";
import { receivedInvoices } from "./einvoice.js";
import { organizations } from "./organizations.js";
import { users } from "./users.js";

/*
 * Mes frais (T2.6 étape 2, ADR-037) : frais saisis, fiche de classement (une par frais, modifiable : le classement n'a
 * aucun effet légal), liens sortie bancaire ↔ document. Le relevé et les factures reçues ne sont jamais modifiés.
 * Tables d'entreprise : RLS forcée, dirigeant seulement, migration 0023.
 */

const noCtrl = (c: unknown, max: number) => sql`${c} IS NULL OR (char_length(${c}) BETWEEN 1 AND ${sql.raw(String(max))} AND ${c} !~ '[[:cntrl:]]')`;

export const expenseCategory = pgEnum("expense_category", [
  "MATERIAUX",
  "SOUS_TRAITANCE",
  "VEHICULE",
  "OUTILLAGE",
  "LOCAL",
  "ASSURANCES",
  "TELEPHONE",
  "LOGICIELS",
  "BANQUE",
  "PUBLICITE",
  "COMPTABLE",
  "SALAIRES",
  "FOURNITURES",
  "AUTRES",
  "PAS_UN_FRAIS",
]);
export const expenseNotReason = pgEnum("expense_not_reason", ["COTISATIONS_IMPOTS", "REMUNERATION_PERSO", "VIREMENT_INTERNE", "DEJA_COMPTE", "AUTRE"]);
export const expenseVatMode = pgEnum("expense_vat_mode", ["FACTURE", "TAUX", "MONTANT", "SANS_TVA", "NON_RECUPERABLE", "INCONNUE"]);
export const expenseSource = pgEnum("expense_source", ["RECUE", "BANQUE", "SAISIE"]);
export const expenseSuggestedBy = pgEnum("expense_suggested_by", ["FOURNISSEUR", "MOTS", "AUCUN"]);

/** Frais saisi à la main (espèces, ticket, carte personnelle). Supprimé en douceur tant qu'il n'est pas relié. */
export const expenseEntries = pgTable(
  "expense_entries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    spentOn: date("spent_on", { mode: "string" }).notNull(),
    supplier: text("supplier").notNull(),
    label: text("label"),
    amountTtcCents: bigint("amount_ttc_cents", { mode: "number" }).notNull(),
    createdBy: uuid("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("expense_entries_org_id_uq").on(t.organizationId, t.id),
    foreignKey({ name: "expense_entries_creator_same_org_fk", columns: [t.organizationId, t.createdBy], foreignColumns: [users.organizationId, users.id] }),
    check("expense_entries_texts", sql`char_length(${t.supplier}) BETWEEN 1 AND 120 AND ${t.supplier} !~ '[[:cntrl:]]' AND (${noCtrl(t.label, 200)})`),
    check("expense_entries_amount", sql`${t.amountTtcCents} BETWEEN 1 AND 10000000000`),
    index("expense_entries_org_date_idx").on(t.organizationId, t.spentOn),
  ],
);

/** Fiche de classement : une par frais (facture reçue, sortie bancaire ou frais saisi). */
export const expenseClassifications = pgTable(
  "expense_classifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    source: expenseSource("source").notNull(),
    receivedInvoiceId: uuid("received_invoice_id"),
    bankLineId: uuid("bank_line_id"),
    expenseEntryId: uuid("expense_entry_id"),
    category: expenseCategory("category").notNull(),
    notExpenseReason: expenseNotReason("not_expense_reason"),
    /** Vide : entreprise en franchise au moment du classement. */
    vatMode: expenseVatMode("vat_mode"),
    vatRateBp: integer("vat_rate_bp"),
    vatCents: bigint("vat_cents", { mode: "number" }),
    /** Montants saisis par le dirigeant pour une facture reçue illisible (seulement). */
    amountTtcCents: bigint("amount_ttc_cents", { mode: "number" }),
    amountHtCents: bigint("amount_ht_cents", { mode: "number" }),
    suggestedBy: expenseSuggestedBy("suggested_by").notNull(),
    updatedBy: uuid("updated_by").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("expense_classifications_org_id_uq").on(t.organizationId, t.id),
    uniqueIndex("expense_classifications_received_uq").on(t.organizationId, t.receivedInvoiceId),
    uniqueIndex("expense_classifications_bank_uq").on(t.organizationId, t.bankLineId),
    uniqueIndex("expense_classifications_entry_uq").on(t.organizationId, t.expenseEntryId),
    foreignKey({ name: "expense_classifications_received_same_org_fk", columns: [t.organizationId, t.receivedInvoiceId], foreignColumns: [receivedInvoices.organizationId, receivedInvoices.id] }),
    foreignKey({ name: "expense_classifications_bank_same_org_fk", columns: [t.organizationId, t.bankLineId], foreignColumns: [bankLines.organizationId, bankLines.id] }),
    foreignKey({ name: "expense_classifications_entry_same_org_fk", columns: [t.organizationId, t.expenseEntryId], foreignColumns: [expenseEntries.organizationId, expenseEntries.id] }),
    foreignKey({ name: "expense_classifications_user_same_org_fk", columns: [t.organizationId, t.updatedBy], foreignColumns: [users.organizationId, users.id] }),
    check(
      "expense_classifications_source",
      sql`CASE ${t.source}
        WHEN 'RECUE' THEN ${t.receivedInvoiceId} IS NOT NULL AND ${t.bankLineId} IS NULL AND ${t.expenseEntryId} IS NULL
        WHEN 'BANQUE' THEN ${t.bankLineId} IS NOT NULL AND ${t.receivedInvoiceId} IS NULL AND ${t.expenseEntryId} IS NULL
        ELSE ${t.expenseEntryId} IS NOT NULL AND ${t.receivedInvoiceId} IS NULL AND ${t.bankLineId} IS NULL END`,
    ),
    check("expense_classifications_reason", sql`(${t.category} = 'PAS_UN_FRAIS') = (${t.notExpenseReason} IS NOT NULL)`),
    check(
      "expense_classifications_vat",
      sql`(${t.vatMode} IS DISTINCT FROM 'FACTURE' OR ${t.source} = 'RECUE')
        AND ((${t.vatMode} = 'TAUX') = (${t.vatRateBp} IS NOT NULL))
        AND ((${t.vatMode} = 'MONTANT') = (${t.vatCents} IS NOT NULL))
        AND (${t.vatRateBp} IS NULL OR ${t.vatRateBp} BETWEEN 1 AND 10000)
        AND (${t.vatCents} IS NULL OR ${t.vatCents} BETWEEN 0 AND 10000000000)`,
    ),
    check(
      "expense_classifications_amounts",
      sql`(${t.amountTtcCents} IS NULL OR ${t.source} = 'RECUE')
        AND (${t.amountHtCents} IS NULL OR ${t.amountTtcCents} IS NOT NULL)
        AND (${t.amountTtcCents} IS NULL OR ${t.amountTtcCents} BETWEEN 0 AND 10000000000)
        AND (${t.amountHtCents} IS NULL OR (${t.amountHtCents} BETWEEN 0 AND 10000000000 AND ${t.amountHtCents} <= ${t.amountTtcCents}))`,
    ),
  ],
);

/** Lien 1 pour 1 entre une sortie bancaire et le document qu'elle paie. Délier = supprimer la ligne. */
export const expenseLinks = pgTable(
  "expense_links",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    bankLineId: uuid("bank_line_id").notNull(),
    receivedInvoiceId: uuid("received_invoice_id"),
    expenseEntryId: uuid("expense_entry_id"),
    createdBy: uuid("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("expense_links_org_id_uq").on(t.organizationId, t.id),
    uniqueIndex("expense_links_bank_uq").on(t.organizationId, t.bankLineId),
    uniqueIndex("expense_links_received_uq").on(t.organizationId, t.receivedInvoiceId),
    uniqueIndex("expense_links_entry_uq").on(t.organizationId, t.expenseEntryId),
    foreignKey({ name: "expense_links_bank_same_org_fk", columns: [t.organizationId, t.bankLineId], foreignColumns: [bankLines.organizationId, bankLines.id] }),
    foreignKey({ name: "expense_links_received_same_org_fk", columns: [t.organizationId, t.receivedInvoiceId], foreignColumns: [receivedInvoices.organizationId, receivedInvoices.id] }),
    foreignKey({ name: "expense_links_entry_same_org_fk", columns: [t.organizationId, t.expenseEntryId], foreignColumns: [expenseEntries.organizationId, expenseEntries.id] }),
    foreignKey({ name: "expense_links_creator_same_org_fk", columns: [t.organizationId, t.createdBy], foreignColumns: [users.organizationId, users.id] }),
    check("expense_links_one_doc", sql`(${t.receivedInvoiceId} IS NULL) <> (${t.expenseEntryId} IS NULL)`),
  ],
);
