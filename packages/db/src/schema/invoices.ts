import { sql } from "drizzle-orm";
import { bigint, boolean, check, date, foreignKey, index, integer, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { bytea } from "./bytea.js";
import { catalogItems, stockUnit } from "./catalog.js";
import { organizations } from "./organizations.js";
import { clients, quotes } from "./quotes.js";
import { taxActivityType } from "./tax-rates.js";
import { users } from "./users.js";

/*
 * Factures et avoirs (T2.3, ADR-028). Toutes ces tables : RLS forcée, bonne entreprise ET rôle `ADMIN` ou `SYSTEM`
 * (migration 0012). Le salarié ne lit rien. Une facture émise est figée par le déclencheur `invoices_freeze` :
 * aucune modification, aucune suppression ; la correction passe par un avoir.
 */

const VAT_CATS = sql`('NORMAL', 'INTERMEDIAIRE', 'REDUIT', 'PARTICULIER', 'DOM_1_75', 'DOM_1_05')`;
const noCtrl = (c: unknown, max: number) => sql`${c} IS NULL OR (char_length(${c}) BETWEEN 1 AND ${sql.raw(String(max))} AND ${c} !~ '[[:cntrl:]]')`;
const noCtrlMultiline = (c: unknown, max: number) =>
  sql`${c} IS NULL OR (char_length(${c}) BETWEEN 1 AND ${sql.raw(String(max))} AND ${c} !~ '[\\x01-\\x09\\x0b\\x0c\\x0e-\\x1f\\x7f-\\x9f]')`;

export const invoiceKind = pgEnum("invoice_kind", ["FACTURE", "AVOIR", "ACOMPTE"]);
/** Facture d'acompte : acompte prévu au devis, pourcentage du devis (points de base) ou montant TTC (centimes). */
export const depositMode = pgEnum("deposit_mode", ["DEVIS", "POURCENTAGE", "MONTANT"]);
export const invoiceStatus = pgEnum("invoice_status", ["BROUILLON", "EMISE"]);
export const invoiceSeries = pgEnum("invoice_series", ["F", "A"]);
export const lineNature = pgEnum("line_nature", ["BIEN", "SERVICE"]);
export const operationNature = pgEnum("operation_nature", ["BIENS", "SERVICES", "BIENS_ET_SERVICES"]);
export const paymentMethod = pgEnum("payment_method", ["VIREMENT", "CHEQUE", "ESPECES", "CARTE", "AUTRE"]);

/** Réglages des factures, une ligne par entreprise (absente = valeurs par défaut de `@timbak/shared`). */
export const invoiceSettings = pgTable(
  "invoice_settings",
  {
    organizationId: uuid("organization_id")
      .primaryKey()
      .references(() => organizations.id),
    paymentDays: integer("payment_days").notNull(),
    latePenaltyText: text("late_penalty_text").notNull(),
    discountText: text("discount_text").notNull(),
    vatNumber: text("vat_number"),
    vatNumberConfirmedAt: timestamp("vat_number_confirmed_at", { withTimezone: true }),
    shareCapitalCents: bigint("share_capital_cents", { mode: "number" }),
    registration: text("registration"),
    vatOnDebits: boolean("vat_on_debits").notNull(),
    approvedCenter: boolean("approved_center").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("invoice_settings_days", sql`${t.paymentDays} BETWEEN 0 AND 60`),
    check("invoice_settings_texts", sql`char_length(${t.latePenaltyText}) BETWEEN 1 AND 300 AND ${t.latePenaltyText} !~ '[[:cntrl:]]' AND char_length(${t.discountText}) BETWEEN 1 AND 200 AND ${t.discountText} !~ '[[:cntrl:]]'`),
    check("invoice_settings_vat_number", sql`(${t.vatNumber} IS NULL OR ${t.vatNumber} ~ '^FR[0-9A-Z]{2}[0-9]{9}$') AND (${t.vatNumberConfirmedAt} IS NULL OR ${t.vatNumber} IS NOT NULL)`),
    check("invoice_settings_capital", sql`${t.shareCapitalCents} IS NULL OR ${t.shareCapitalCents} BETWEEN 1 AND 100000000000`),
    check("invoice_settings_registration", noCtrl(t.registration, 120)),
  ],
);

export const invoices = pgTable(
  "invoices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    kind: invoiceKind("kind").notNull(),
    status: invoiceStatus("status").notNull().default("BROUILLON"),
    clientId: uuid("client_id"),
    quoteId: uuid("quote_id"),
    /** Avoir : la facture qu'il crédite. */
    creditedInvoiceId: uuid("credited_invoice_id"),
    /** Copie faite par « Corriger cette facture » : la facture corrigée. */
    correctsInvoiceId: uuid("corrects_invoice_id"),
    /** Facture d'acompte seulement : comment le montant est choisi, et sa valeur (nulle pour `DEVIS`). */
    depositMode: depositMode("deposit_mode"),
    depositValue: bigint("deposit_value", { mode: "number" }),
    site: text("site"),
    operationDate: date("operation_date", { mode: "string" }),
    purchaseOrder: text("purchase_order"),
    paymentDays: integer("payment_days").notNull(),
    note: text("note"),
    // Rempli à l'émission, puis figé.
    series: invoiceSeries("series"),
    year: integer("year"),
    seq: integer("seq"),
    number: text("number"),
    issuedOn: date("issued_on", { mode: "string" }),
    dueOn: date("due_on", { mode: "string" }),
    operationNature: operationNature("operation_nature"),
    chargesVat: boolean("charges_vat"),
    totalHtCents: bigint("total_ht_cents", { mode: "number" }),
    totalVatCents: bigint("total_vat_cents", { mode: "number" }),
    totalTtcCents: bigint("total_ttc_cents", { mode: "number" }),
    companySnapshot: jsonb("company_snapshot"),
    clientSnapshot: jsonb("client_snapshot"),
    mentionsSnapshot: jsonb("mentions_snapshot"),
    issuedBy: uuid("issued_by"),
    issuedAt: timestamp("issued_at", { withTimezone: true }),
    createdBy: uuid("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("invoices_org_id_uq").on(t.organizationId, t.id),
    uniqueIndex("invoices_org_number_uq").on(t.organizationId, t.number),
    uniqueIndex("invoices_org_series_year_seq_uq").on(t.organizationId, t.series, t.year, t.seq),
    foreignKey({ name: "invoices_client_same_org_fk", columns: [t.organizationId, t.clientId], foreignColumns: [clients.organizationId, clients.id] }),
    foreignKey({ name: "invoices_quote_same_org_fk", columns: [t.organizationId, t.quoteId], foreignColumns: [quotes.organizationId, quotes.id] }),
    foreignKey({ name: "invoices_creator_same_org_fk", columns: [t.organizationId, t.createdBy], foreignColumns: [users.organizationId, users.id] }),
    foreignKey({ name: "invoices_issuer_same_org_fk", columns: [t.organizationId, t.issuedBy], foreignColumns: [users.organizationId, users.id] }),
    check("invoices_days", sql`${t.paymentDays} BETWEEN 0 AND 60`),
    check("invoices_site", noCtrlMultiline(t.site, 300)),
    check("invoices_note", noCtrlMultiline(t.note, 1000)),
    check("invoices_purchase_order", noCtrl(t.purchaseOrder, 60)),
    // Un avoir crédite toujours une facture ; une facture n'en crédite aucune.
    // Comparaisons en texte : la valeur `ACOMPTE` est ajoutée dans la même migration (0013).
    check(
      "invoices_kind_links",
      sql`(${t.kind}::text = 'AVOIR') = (${t.creditedInvoiceId} IS NOT NULL) AND (${t.kind}::text <> 'AVOIR' OR (${t.quoteId} IS NULL AND ${t.correctsInvoiceId} IS NULL))
          AND (${t.kind}::text <> 'ACOMPTE' OR ${t.quoteId} IS NOT NULL)`,
    ),
    // Une facture d'acompte porte son mode ; aucune autre n'en porte.
    check(
      "invoices_deposit",
      sql`(${t.kind}::text = 'ACOMPTE') = (${t.depositMode} IS NOT NULL)
          AND CASE ${t.depositMode}::text
                WHEN 'DEVIS' THEN ${t.depositValue} IS NULL
                WHEN 'POURCENTAGE' THEN ${t.depositValue} BETWEEN 1 AND 10000
                WHEN 'MONTANT' THEN ${t.depositValue} BETWEEN 1 AND 10000000000
                ELSE ${t.depositValue} IS NULL
              END`,
    ),
    // Une facture émise porte tout ce qui a été figé ; un brouillon n'en porte rien.
    check(
      "invoices_issued_fields",
      sql`CASE WHEN ${t.status} = 'BROUILLON' THEN
            ${t.series} IS NULL AND ${t.year} IS NULL AND ${t.seq} IS NULL AND ${t.number} IS NULL AND ${t.issuedOn} IS NULL AND ${t.dueOn} IS NULL
            AND ${t.totalTtcCents} IS NULL AND ${t.companySnapshot} IS NULL AND ${t.issuedBy} IS NULL AND ${t.issuedAt} IS NULL
          ELSE
            ${t.series} IS NOT NULL AND ${t.series}::text = CASE ${t.kind}::text WHEN 'AVOIR' THEN 'A' ELSE 'F' END
            AND ${t.year} BETWEEN 2000 AND 2999 AND ${t.seq} >= 1
            AND ${t.number} = ${t.series}::text || '-' || ${t.year}::text || '-' || lpad(${t.seq}::text, greatest(4, char_length(${t.seq}::text)), '0')
            AND ${t.issuedOn} IS NOT NULL AND extract(year FROM ${t.issuedOn}) = ${t.year} AND ${t.dueOn} >= ${t.issuedOn}
            AND ${t.operationDate} IS NOT NULL AND ${t.operationDate} <= ${t.issuedOn} AND ${t.operationNature} IS NOT NULL
            AND ${t.clientId} IS NOT NULL AND ${t.chargesVat} IS NOT NULL
            AND ${t.totalHtCents} >= 0 AND ${t.totalVatCents} >= 0 AND ${t.totalTtcCents} = ${t.totalHtCents} + ${t.totalVatCents}
            AND ${t.totalTtcCents} <= 10000000000 AND ${t.companySnapshot} IS NOT NULL AND ${t.clientSnapshot} IS NOT NULL AND ${t.mentionsSnapshot} IS NOT NULL
            AND ${t.issuedBy} IS NOT NULL AND ${t.issuedAt} IS NOT NULL
          END`,
    ),
    index("invoices_org_updated_idx").on(t.organizationId, t.updatedAt),
    index("invoices_org_quote_idx").on(t.organizationId, t.quoteId),
    index("invoices_org_credited_idx").on(t.organizationId, t.creditedInvoiceId),
  ],
);

export const invoiceLines = pgTable(
  "invoice_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    invoiceId: uuid("invoice_id").notNull(),
    position: integer("position").notNull(),
    catalogItemId: uuid("catalog_item_id"),
    /** Avoir : la ligne de facture créditée. */
    creditedLineId: uuid("credited_line_id"),
    label: text("label").notNull(),
    unit: stockUnit("unit").notNull(),
    qtyMilli: bigint("qty_milli", { mode: "number" }).notNull(),
    unitPriceCents: integer("unit_price_cents").notNull(),
    vatCategory: taxActivityType("vat_category").notNull(),
    nature: lineNature("nature").notNull(),
    /** Avoir : l'article revient en stock. */
    backToStock: boolean("back_to_stock").notNull().default(false),
    // Figés à l'émission.
    vatBp: integer("vat_bp"),
    lineTotalCents: bigint("line_total_cents", { mode: "number" }),
    /** T2.6 (ADR-036) : prix d'achat HT unitaire de l'article, figé à l'émission (jamais sur le PDF ni l'email). */
    purchasePriceHtCents: integer("purchase_price_ht_cents"),
    /** T2.6 : vrai pour toute ligne émise depuis l'étape 1 — le prix (ou son absence) ne suit plus le catalogue. */
    costFrozen: boolean("cost_frozen").notNull().default(false),
  },
  (t) => [
    uniqueIndex("invoice_lines_invoice_position_uq").on(t.invoiceId, t.position),
    uniqueIndex("invoice_lines_org_id_uq").on(t.organizationId, t.id),
    foreignKey({ name: "invoice_lines_invoice_same_org_fk", columns: [t.organizationId, t.invoiceId], foreignColumns: [invoices.organizationId, invoices.id] }).onDelete("cascade"),
    foreignKey({ name: "invoice_lines_item_same_org_fk", columns: [t.organizationId, t.catalogItemId], foreignColumns: [catalogItems.organizationId, catalogItems.id] }),
    check("invoice_lines_position", sql`${t.position} BETWEEN 0 AND 199`),
    check("invoice_lines_label", sql`char_length(${t.label}) BETWEEN 1 AND 200 AND ${t.label} !~ '[[:cntrl:]]'`),
    check("invoice_lines_qty", sql`${t.qtyMilli} BETWEEN 1 AND 1000000000 AND (${t.unit} NOT IN ('PIECE', 'FORFAIT') OR ${t.qtyMilli} % 1000 = 0)`),
    check("invoice_lines_price", sql`${t.unitPriceCents} BETWEEN 0 AND 100000000`),
    check("invoice_lines_vat", sql`${t.vatCategory} IN ${VAT_CATS} AND (${t.vatBp} IS NULL OR ${t.vatBp} BETWEEN 0 AND 10000)`),
    check("invoice_lines_frozen", sql`(${t.vatBp} IS NULL) = (${t.lineTotalCents} IS NULL) AND (${t.lineTotalCents} IS NULL OR ${t.lineTotalCents} >= 0)`),
    check("invoice_lines_cost", sql`${t.purchasePriceHtCents} IS NULL OR (${t.costFrozen} AND ${t.purchasePriceHtCents} BETWEEN 0 AND 100000000)`),
    check("invoice_lines_stock", sql`NOT ${t.backToStock} OR (${t.creditedLineId} IS NOT NULL AND ${t.catalogItemId} IS NOT NULL)`),
    index("invoice_lines_org_item_idx").on(t.organizationId, t.catalogItemId),
    index("invoice_lines_org_credited_idx").on(t.organizationId, t.creditedLineId),
  ],
);

/** Base HT et TVA par taux, figées à l'émission. Ajout seulement. */
export const invoiceVatTotals = pgTable(
  "invoice_vat_totals",
  {
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    invoiceId: uuid("invoice_id").notNull(),
    vatBp: integer("vat_bp").notNull(),
    baseCents: bigint("base_cents", { mode: "number" }).notNull(),
    vatCents: bigint("vat_cents", { mode: "number" }).notNull(),
  },
  (t) => [
    primaryKey({ name: "invoice_vat_totals_pk", columns: [t.invoiceId, t.vatBp] }),
    foreignKey({ name: "invoice_vat_totals_invoice_same_org_fk", columns: [t.organizationId, t.invoiceId], foreignColumns: [invoices.organizationId, invoices.id] }),
    check("invoice_vat_totals_values", sql`${t.vatBp} BETWEEN 0 AND 10000 AND ${t.baseCents} >= 0 AND ${t.vatCents} >= 0`),
  ],
);

/**
 * Dernier rang par entreprise, série et année locale, verrouillé pendant l'émission. `start_set_at` : numéro de départ
 * réglé une seule fois par le dirigeant avant la première facture de l'année dans Timbak (choix de Nicolas).
 */
export const invoiceCounters = pgTable(
  "invoice_counters",
  {
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    series: invoiceSeries("series").notNull(),
    year: integer("year").notNull(),
    lastSeq: integer("last_seq").notNull(),
    startSetAt: timestamp("start_set_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ name: "invoice_counters_pk", columns: [t.organizationId, t.series, t.year] }),
    check("invoice_counters_values", sql`${t.year} BETWEEN 2000 AND 2999 AND ${t.lastSeq} BETWEEN 0 AND 999999`),
  ],
);

/** PDF émis : ajout seulement, empreinte SHA-256 des octets exacts conservés (ADR-016). */
export const invoiceDocuments = pgTable(
  "invoice_documents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    invoiceId: uuid("invoice_id").notNull(),
    pdf: bytea("pdf").notNull(),
    sha256: text("sha256").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("invoice_documents_invoice_uq").on(t.invoiceId),
    foreignKey({ name: "invoice_documents_invoice_same_org_fk", columns: [t.organizationId, t.invoiceId], foreignColumns: [invoices.organizationId, invoices.id] }),
    check("invoice_documents_size", sql`octet_length(${t.pdf}) BETWEEN 100 AND 2097152`),
    check("invoice_documents_sha256", sql`${t.sha256} ~ '^[0-9a-f]{64}$'`),
  ],
);

/** Paiements notés par le dirigeant : ajout seulement ; une annulation est une ligne qui renvoie au paiement annulé. */
export const invoicePayments = pgTable(
  "invoice_payments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    invoiceId: uuid("invoice_id").notNull(),
    paidOn: date("paid_on", { mode: "string" }).notNull(),
    method: paymentMethod("method").notNull(),
    amountCents: bigint("amount_cents", { mode: "number" }).notNull(),
    cancelsPaymentId: uuid("cancels_payment_id"),
    note: text("note"),
    createdBy: uuid("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("invoice_payments_org_id_uq").on(t.organizationId, t.id),
    uniqueIndex("invoice_payments_cancels_uq").on(t.cancelsPaymentId),
    foreignKey({ name: "invoice_payments_invoice_same_org_fk", columns: [t.organizationId, t.invoiceId], foreignColumns: [invoices.organizationId, invoices.id] }),
    foreignKey({ name: "invoice_payments_cancels_same_org_fk", columns: [t.organizationId, t.cancelsPaymentId], foreignColumns: [t.organizationId, t.id] }),
    foreignKey({ name: "invoice_payments_creator_same_org_fk", columns: [t.organizationId, t.createdBy], foreignColumns: [users.organizationId, users.id] }),
    check("invoice_payments_amount", sql`${t.amountCents} BETWEEN 1 AND 10000000000`),
    check("invoice_payments_note", noCtrl(t.note, 200)),
    index("invoice_payments_org_invoice_idx").on(t.organizationId, t.invoiceId),
  ],
);

/**
 * Acomptes déduits par une facture de solde (T2.3 étape 2, ADR-029) : une ligne par acompte et par taux, écrite à
 * l'émission du solde puis figée (numéro et date de l'acompte recopiés). Sans TVA : un seul taux 0.
 */
export const invoiceDepositDeductions = pgTable(
  "invoice_deposit_deductions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    /** La facture de solde. */
    invoiceId: uuid("invoice_id").notNull(),
    /** La facture d'acompte déduite. */
    depositInvoiceId: uuid("deposit_invoice_id").notNull(),
    depositNumber: text("deposit_number").notNull(),
    depositIssuedOn: date("deposit_issued_on", { mode: "string" }).notNull(),
    vatBp: integer("vat_bp").notNull(),
    baseCents: bigint("base_cents", { mode: "number" }).notNull(),
    vatCents: bigint("vat_cents", { mode: "number" }).notNull(),
  },
  (t) => [
    uniqueIndex("invoice_deposit_deductions_org_id_uq").on(t.organizationId, t.id),
    uniqueIndex("invoice_deposit_deductions_line_uq").on(t.invoiceId, t.depositInvoiceId, t.vatBp),
    foreignKey({ name: "invoice_deposit_deductions_invoice_same_org_fk", columns: [t.organizationId, t.invoiceId], foreignColumns: [invoices.organizationId, invoices.id] }),
    foreignKey({ name: "invoice_deposit_deductions_deposit_same_org_fk", columns: [t.organizationId, t.depositInvoiceId], foreignColumns: [invoices.organizationId, invoices.id] }),
    check("invoice_deposit_deductions_values", sql`${t.vatBp} BETWEEN 0 AND 10000 AND ${t.baseCents} >= 0 AND ${t.vatCents} >= 0 AND ${t.baseCents} + ${t.vatCents} > 0`),
    check("invoice_deposit_deductions_number", sql`${t.depositNumber} ~ '^F-[0-9]{4}-[0-9]{4,}$'`),
    index("invoice_deposit_deductions_org_deposit_idx").on(t.organizationId, t.depositInvoiceId),
  ],
);
