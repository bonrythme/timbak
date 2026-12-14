import { sql } from "drizzle-orm";
import { bigint, check, date, foreignKey, index, integer, jsonb, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { invoicePayments } from "./invoices.js";
import { receiptEntries, urssafDeclarations } from "./micro.js";
import { organizations } from "./organizations.js";
import { users } from "./users.js";

/*
 * Ma banque (T2.4 étape 2, ADR-031) : comptes, relevés importés ligne par ligne, pointages. Tables d'entreprise :
 * RLS forcée, bonne entreprise ET dirigeant seulement (aucune tâche de fond n'écrit la banque), migration 0015.
 * Imports, lignes et pointages en ajout seulement ; seuls le nom du compte et ses réglages de lecture se modifient.
 * Le fichier brut n'est jamais gardé.
 */

const noCtrl = (c: unknown, max: number) => sql`${c} IS NULL OR (char_length(${c}) BETWEEN 1 AND ${sql.raw(String(max))} AND ${c} !~ '[[:cntrl:]]')`;

export const bankFormat = pgEnum("bank_format", ["CSV", "OFX", "PDF"]);
export const bankMatchKind = pgEnum("bank_match_kind", ["PAIEMENT_CREE", "PAIEMENT_RELIE", "RECETTE_SANS_FACTURE", "URSSAF", "TVA", "IGNOREE"]);

/** Compte bancaire nommé par le dirigeant ; 4 derniers chiffres seulement, jamais l'IBAN. */
export const bankAccounts = pgTable(
  "bank_accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    name: text("name").notNull(),
    last4: text("last4"),
    /** Réglages de lecture CSV retenus pour ce compte (colonnes, sens, format de date). */
    csvMapping: jsonb("csv_mapping"),
    createdBy: uuid("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("bank_accounts_org_id_uq").on(t.organizationId, t.id),
    foreignKey({ name: "bank_accounts_creator_same_org_fk", columns: [t.organizationId, t.createdBy], foreignColumns: [users.organizationId, users.id] }),
    check("bank_accounts_name", sql`char_length(btrim(${t.name})) BETWEEN 1 AND 60 AND ${t.name} !~ '[[:cntrl:]]'`),
    check("bank_accounts_last4", sql`${t.last4} IS NULL OR ${t.last4} ~ '^[0-9]{4}$'`),
    check("bank_accounts_mapping", sql`${t.csvMapping} IS NULL OR jsonb_typeof(${t.csvMapping}) = 'object'`),
  ],
);

/** Un relevé importé (ou le retrait d'un import : ligne qui renvoie à l'import retiré, sans lignes). */
export const bankImports = pgTable(
  "bank_imports",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    accountId: uuid("account_id").notNull(),
    format: bankFormat("format").notNull(),
    periodStart: date("period_start", { mode: "string" }).notNull(),
    periodEnd: date("period_end", { mode: "string" }).notNull(),
    balanceCents: bigint("balance_cents", { mode: "number" }),
    balanceOn: date("balance_on", { mode: "string" }),
    lineCount: integer("line_count").notNull(),
    cancelsImportId: uuid("cancels_import_id"),
    createdBy: uuid("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("bank_imports_org_id_uq").on(t.organizationId, t.id),
    uniqueIndex("bank_imports_cancels_uq").on(t.cancelsImportId),
    foreignKey({ name: "bank_imports_account_same_org_fk", columns: [t.organizationId, t.accountId], foreignColumns: [bankAccounts.organizationId, bankAccounts.id] }),
    foreignKey({ name: "bank_imports_cancels_same_org_fk", columns: [t.organizationId, t.cancelsImportId], foreignColumns: [t.organizationId, t.id] }),
    foreignKey({ name: "bank_imports_creator_same_org_fk", columns: [t.organizationId, t.createdBy], foreignColumns: [users.organizationId, users.id] }),
    check("bank_imports_period", sql`${t.periodEnd} >= ${t.periodStart}`),
    check("bank_imports_balance", sql`(${t.balanceCents} IS NULL) = (${t.balanceOn} IS NULL) AND (${t.balanceCents} IS NULL OR ${t.balanceCents} BETWEEN -10000000000 AND 10000000000)`),
    check("bank_imports_count", sql`${t.lineCount} >= 0 AND (${t.cancelsImportId} IS NULL OR (${t.lineCount} = 0 AND ${t.balanceCents} IS NULL))`),
    index("bank_imports_account_idx").on(t.organizationId, t.accountId),
  ],
);

/** Une opération du relevé, telle que lue (positif = entrée, négatif = sortie). */
export const bankLines = pgTable(
  "bank_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    importId: uuid("import_id").notNull(),
    accountId: uuid("account_id").notNull(),
    operationOn: date("operation_on", { mode: "string" }).notNull(),
    label: text("label").notNull(),
    amountCents: bigint("amount_cents", { mode: "number" }).notNull(),
    bankRef: text("bank_ref"),
    fingerprint: text("fingerprint").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("bank_lines_org_id_uq").on(t.organizationId, t.id),
    foreignKey({ name: "bank_lines_import_same_org_fk", columns: [t.organizationId, t.importId], foreignColumns: [bankImports.organizationId, bankImports.id] }),
    foreignKey({ name: "bank_lines_account_same_org_fk", columns: [t.organizationId, t.accountId], foreignColumns: [bankAccounts.organizationId, bankAccounts.id] }),
    check("bank_lines_amount", sql`${t.amountCents} <> 0 AND ${t.amountCents} BETWEEN -10000000000 AND 10000000000`),
    check("bank_lines_texts", sql`char_length(${t.label}) BETWEEN 1 AND 300 AND ${t.label} !~ '[[:cntrl:]]' AND (${noCtrl(t.bankRef, 120)}) AND char_length(${t.fingerprint}) BETWEEN 1 AND 400`),
    index("bank_lines_account_date_idx").on(t.organizationId, t.accountId, t.operationOn),
  ],
);

/**
 * Pointage d'une opération (ou, sans opération, « Déjà payé » URSSAF et « TVA payée jusqu'au »). Une annulation est
 * une ligne qui reprend le pointage annulé et y renvoie. Au plus un pointage vivant par opération, par paiement et
 * par déclaration (contrôlé par le déclencheur de la migration, sous verrou).
 */
export const bankMatches = pgTable(
  "bank_matches",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    lineId: uuid("line_id"),
    kind: bankMatchKind("kind").notNull(),
    paymentId: uuid("payment_id"),
    receiptEntryId: uuid("receipt_entry_id"),
    declarationId: uuid("declaration_id"),
    vatPaidUntil: date("vat_paid_until", { mode: "string" }),
    cancelsMatchId: uuid("cancels_match_id"),
    createdBy: uuid("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("bank_matches_org_id_uq").on(t.organizationId, t.id),
    uniqueIndex("bank_matches_cancels_uq").on(t.cancelsMatchId),
    foreignKey({ name: "bank_matches_line_same_org_fk", columns: [t.organizationId, t.lineId], foreignColumns: [bankLines.organizationId, bankLines.id] }),
    foreignKey({ name: "bank_matches_payment_same_org_fk", columns: [t.organizationId, t.paymentId], foreignColumns: [invoicePayments.organizationId, invoicePayments.id] }),
    foreignKey({ name: "bank_matches_receipt_same_org_fk", columns: [t.organizationId, t.receiptEntryId], foreignColumns: [receiptEntries.organizationId, receiptEntries.id] }),
    foreignKey({ name: "bank_matches_declaration_same_org_fk", columns: [t.organizationId, t.declarationId], foreignColumns: [urssafDeclarations.organizationId, urssafDeclarations.id] }),
    foreignKey({ name: "bank_matches_cancels_same_org_fk", columns: [t.organizationId, t.cancelsMatchId], foreignColumns: [t.organizationId, t.id] }),
    foreignKey({ name: "bank_matches_creator_same_org_fk", columns: [t.organizationId, t.createdBy], foreignColumns: [users.organizationId, users.id] }),
    // Chaque sorte porte exactement ce qu'il lui faut.
    check(
      "bank_matches_kind",
      sql`CASE ${t.kind}
        WHEN 'PAIEMENT_CREE' THEN ${t.lineId} IS NOT NULL AND ${t.paymentId} IS NOT NULL AND ${t.receiptEntryId} IS NULL AND ${t.declarationId} IS NULL AND ${t.vatPaidUntil} IS NULL
        WHEN 'PAIEMENT_RELIE' THEN ${t.lineId} IS NOT NULL AND ${t.paymentId} IS NOT NULL AND ${t.receiptEntryId} IS NULL AND ${t.declarationId} IS NULL AND ${t.vatPaidUntil} IS NULL
        WHEN 'RECETTE_SANS_FACTURE' THEN ${t.lineId} IS NOT NULL AND ${t.paymentId} IS NULL AND ${t.receiptEntryId} IS NOT NULL AND ${t.declarationId} IS NULL AND ${t.vatPaidUntil} IS NULL
        WHEN 'URSSAF' THEN ${t.paymentId} IS NULL AND ${t.receiptEntryId} IS NULL AND ${t.declarationId} IS NOT NULL AND ${t.vatPaidUntil} IS NULL
        WHEN 'TVA' THEN ${t.paymentId} IS NULL AND ${t.receiptEntryId} IS NULL AND ${t.declarationId} IS NULL AND ${t.vatPaidUntil} IS NOT NULL
        WHEN 'IGNOREE' THEN ${t.lineId} IS NOT NULL AND ${t.paymentId} IS NULL AND ${t.receiptEntryId} IS NULL AND ${t.declarationId} IS NULL AND ${t.vatPaidUntil} IS NULL
      END`,
    ),
    index("bank_matches_line_idx").on(t.lineId),
    index("bank_matches_payment_idx").on(t.paymentId),
  ],
);
