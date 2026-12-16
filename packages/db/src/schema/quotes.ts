import { sql } from "drizzle-orm";
import { bigint, boolean, check, date, foreignKey, index, integer, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { bytea } from "./bytea.js";
import { catalogItems, stockUnit } from "./catalog.js";
import { organizations } from "./organizations.js";
import { leaderSignatures } from "./signature.js";
import { taxActivityType } from "./tax-rates.js";
import { users } from "./users.js";

/*
 * Devis (T2.2, ADR-026). Toutes ces tables : RLS forcée, bonne entreprise ET rôle `ADMIN` ou `SYSTEM`
 * (migration 0010). Le salarié ne lit rien. Un devis signé est figé par le déclencheur `quotes_freeze`.
 */

const VAT_CATS = sql`('NORMAL', 'INTERMEDIAIRE', 'REDUIT', 'PARTICULIER', 'DOM_1_75', 'DOM_1_05')`;
const noCtrl = (c: unknown, max: number) => sql`${c} IS NULL OR (char_length(${c}) BETWEEN 1 AND ${sql.raw(String(max))} AND ${c} !~ '[[:cntrl:]]')`;

export const clientKind = pgEnum("client_kind", ["PARTICULIER", "PROFESSIONNEL"]);

/** Fiche client : jamais supprimée, archivée. Type et SIREN ajoutés en T2.3 (vides pour les fiches existantes). */
export const clients = pgTable(
  "clients",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    name: text("name").notNull(),
    email: text("email"),
    phone: text("phone"),
    addressLine1: text("address_line1"),
    addressLine2: text("address_line2"),
    postalCode: text("postal_code"),
    city: text("city"),
    kind: clientKind("kind"),
    siren: text("siren"),
    /** T2.4 étape 3c : pays du client (code ISO), France par défaut (DOM compris). */
    country: text("country").notNull().default("FR"),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    /** T4.3 1b (ADR-048) : anonymisé par le dirigeant ; toujours archivé, plus jamais modifiable. */
    anonymizedAt: timestamp("anonymized_at", { withTimezone: true }),
    createdBy: uuid("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("clients_anonymized_archived", sql`${t.anonymizedAt} IS NULL OR ${t.archivedAt} IS NOT NULL`),
    uniqueIndex("clients_org_id_uq").on(t.organizationId, t.id),
    foreignKey({ name: "clients_creator_same_org_fk", columns: [t.organizationId, t.createdBy], foreignColumns: [users.organizationId, users.id] }),
    check("clients_name", sql`char_length(${t.name}) BETWEEN 1 AND 120 AND ${t.name} !~ '[[:cntrl:]]'`),
    check("clients_email", sql`${t.email} IS NULL OR (char_length(${t.email}) BETWEEN 3 AND 254 AND ${t.email} ~ '^[^[:space:][:cntrl:]@]+@[^[:space:][:cntrl:]@]+$')`),
    check("clients_phone", noCtrl(t.phone, 20)),
    check("clients_address", sql`(${noCtrl(t.addressLine1, 120)}) AND (${noCtrl(t.addressLine2, 120)}) AND (${noCtrl(t.postalCode, 10)}) AND (${noCtrl(t.city, 80)})`),
    check("clients_country", sql`${t.country} ~ '^[A-Z]{2}$'`),
    check("clients_siren", sql`${t.siren} IS NULL OR ${t.siren} ~ '^[0-9]{9}$'`),
    index("clients_org_name_idx").on(t.organizationId, sql`lower(${t.name})`),
  ],
);

/** Réglages des devis, une ligne par entreprise (absente = valeurs par défaut de `@timbak/shared`). */
export const quoteSettings = pgTable(
  "quote_settings",
  {
    organizationId: uuid("organization_id")
      .primaryKey()
      .references(() => organizations.id),
    validityDays: integer("validity_days").notNull(),
    paymentTerms: text("payment_terms").notNull(),
    depositBp: integer("deposit_bp"),
    freeQuote: boolean("free_quote").notNull(),
    insurerName: text("insurer_name"),
    insurancePolicy: text("insurance_policy"),
    insuranceArea: text("insurance_area"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("quote_settings_validity", sql`${t.validityDays} BETWEEN 1 AND 365`),
    check("quote_settings_deposit", sql`${t.depositBp} IS NULL OR ${t.depositBp} BETWEEN 1 AND 10000`),
    check("quote_settings_terms", sql`char_length(${t.paymentTerms}) <= 300 AND ${t.paymentTerms} !~ '[[:cntrl:]]'`),
    check("quote_settings_insurance", sql`(${noCtrl(t.insurerName, 120)}) AND (${noCtrl(t.insurancePolicy, 120)}) AND (${noCtrl(t.insuranceArea, 120)})`),
  ],
);

export const quoteStatus = pgEnum("quote_status", ["BROUILLON", "SIGNE", "ACCEPTE", "REFUSE", "REMPLACE", "ANNULE"]);

export const quotes = pgTable(
  "quotes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    status: quoteStatus("status").notNull().default("BROUILLON"),
    clientId: uuid("client_id"),
    site: text("site"),
    note: text("note"),
    validityDays: integer("validity_days").notNull(),
    depositBp: integer("deposit_bp"),
    // Rempli à la signature, puis figé.
    year: integer("year"),
    seq: integer("seq"),
    number: text("number"),
    signedAt: timestamp("signed_at", { withTimezone: true }),
    signedBy: uuid("signed_by"),
    signatureId: uuid("signature_id").references(() => leaderSignatures.id),
    validUntil: date("valid_until", { mode: "string" }),
    chargesVat: boolean("charges_vat"),
    totalHtCents: bigint("total_ht_cents", { mode: "number" }),
    totalVatCents: bigint("total_vat_cents", { mode: "number" }),
    totalTtcCents: bigint("total_ttc_cents", { mode: "number" }),
    depositCents: bigint("deposit_cents", { mode: "number" }),
    companySnapshot: jsonb("company_snapshot"),
    clientSnapshot: jsonb("client_snapshot"),
    // Suites d'un devis signé.
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    refusedAt: timestamp("refused_at", { withTimezone: true }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    replacedByQuoteId: uuid("replaced_by_quote_id"),
    createdBy: uuid("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    // T3.2 (ADR-039) : heure de la dernière modification voulue (corrigée de l'écart d'horloge, bornée à maintenant).
    editedAt: timestamp("edited_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("quotes_org_id_uq").on(t.organizationId, t.id),
    uniqueIndex("quotes_org_number_uq").on(t.organizationId, t.number),
    uniqueIndex("quotes_org_year_seq_uq").on(t.organizationId, t.year, t.seq),
    foreignKey({ name: "quotes_client_same_org_fk", columns: [t.organizationId, t.clientId], foreignColumns: [clients.organizationId, clients.id] }),
    foreignKey({ name: "quotes_creator_same_org_fk", columns: [t.organizationId, t.createdBy], foreignColumns: [users.organizationId, users.id] }),
    foreignKey({ name: "quotes_signer_same_org_fk", columns: [t.organizationId, t.signedBy], foreignColumns: [users.organizationId, users.id] }),
    check("quotes_validity", sql`${t.validityDays} BETWEEN 1 AND 365`),
    check("quotes_deposit", sql`${t.depositBp} IS NULL OR ${t.depositBp} BETWEEN 1 AND 10000`),
    check("quotes_site", sql`${t.site} IS NULL OR (char_length(${t.site}) BETWEEN 1 AND 300 AND ${t.site} !~ '[\\x01-\\x09\\x0b\\x0c\\x0e-\\x1f\\x7f-\\x9f]')`),
    check("quotes_note", sql`${t.note} IS NULL OR (char_length(${t.note}) BETWEEN 1 AND 1000 AND ${t.note} !~ '[\\x01-\\x09\\x0b\\x0c\\x0e-\\x1f\\x7f-\\x9f]')`),
    // Un devis signé porte tout ce qui a été figé ; un brouillon n'en porte rien.
    check(
      "quotes_signed_fields",
      sql`CASE WHEN ${t.status} = 'BROUILLON' THEN
            ${t.number} IS NULL AND ${t.signedAt} IS NULL AND ${t.totalTtcCents} IS NULL AND ${t.companySnapshot} IS NULL
            AND ${t.year} IS NULL AND ${t.seq} IS NULL AND ${t.validUntil} IS NULL AND ${t.signedBy} IS NULL AND ${t.signatureId} IS NULL
          ELSE
            ${t.number} IS NOT NULL AND ${t.year} IS NOT NULL AND ${t.seq} >= 1 AND ${t.signedAt} IS NOT NULL AND ${t.signedBy} IS NOT NULL
            AND ${t.signatureId} IS NOT NULL AND ${t.validUntil} IS NOT NULL AND ${t.chargesVat} IS NOT NULL AND ${t.clientId} IS NOT NULL
            AND ${t.totalHtCents} >= 0 AND ${t.totalVatCents} >= 0 AND ${t.totalTtcCents} = ${t.totalHtCents} + ${t.totalVatCents}
            AND ${t.totalTtcCents} <= 10000000000 AND ${t.companySnapshot} IS NOT NULL AND ${t.clientSnapshot} IS NOT NULL
            AND (${t.depositBp} IS NULL) = (${t.depositCents} IS NULL)
          END`,
    ),
    check("quotes_accepted", sql`(${t.acceptedAt} IS NOT NULL) = (${t.status} IN ('ACCEPTE', 'ANNULE'))`),
    check("quotes_refused", sql`(${t.refusedAt} IS NOT NULL) = (${t.status} = 'REFUSE')`),
    check("quotes_cancelled", sql`(${t.cancelledAt} IS NOT NULL) = (${t.status} = 'ANNULE')`),
    check("quotes_replaced", sql`(${t.replacedByQuoteId} IS NOT NULL) = (${t.status} = 'REMPLACE')`),
    index("quotes_org_updated_idx").on(t.organizationId, t.updatedAt),
  ],
);

/**
 * T3.2 (ADR-039) : brouillon créé sur un appareil, éventuellement hors ligne. La clé (entreprise, identifiant local)
 * rend la création idempotente ; la ligne reste après l'abandon (`discarded_at`) pour qu'un rejeu ne ressuscite rien.
 * La clé étrangère est posée en SQL (`ON DELETE SET NULL (quote_id)`, que Drizzle ne sait pas écrire).
 */
export const quoteLocalDrafts = pgTable(
  "quote_local_drafts",
  {
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    localDraftId: uuid("local_draft_id").notNull(),
    quoteId: uuid("quote_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    discardedAt: timestamp("discarded_at", { withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.organizationId, t.localDraftId] }), uniqueIndex("quote_local_drafts_quote_uq").on(t.quoteId)],
);

export const quoteLines = pgTable(
  "quote_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    quoteId: uuid("quote_id").notNull(),
    position: integer("position").notNull(),
    catalogItemId: uuid("catalog_item_id"),
    label: text("label").notNull(),
    unit: stockUnit("unit").notNull(),
    qtyMilli: bigint("qty_milli", { mode: "number" }).notNull(),
    unitPriceCents: integer("unit_price_cents").notNull(),
    vatCategory: taxActivityType("vat_category").notNull(),
    // Figés à la signature.
    vatBp: integer("vat_bp"),
    lineTotalCents: bigint("line_total_cents", { mode: "number" }),
  },
  (t) => [
    uniqueIndex("quote_lines_quote_position_uq").on(t.quoteId, t.position),
    foreignKey({ name: "quote_lines_quote_same_org_fk", columns: [t.organizationId, t.quoteId], foreignColumns: [quotes.organizationId, quotes.id] }).onDelete("cascade"),
    foreignKey({ name: "quote_lines_item_same_org_fk", columns: [t.organizationId, t.catalogItemId], foreignColumns: [catalogItems.organizationId, catalogItems.id] }),
    check("quote_lines_position", sql`${t.position} BETWEEN 0 AND 199`),
    check("quote_lines_label", sql`char_length(${t.label}) BETWEEN 1 AND 200 AND ${t.label} !~ '[[:cntrl:]]'`),
    check("quote_lines_qty", sql`${t.qtyMilli} BETWEEN 1 AND 1000000000 AND (${t.unit} NOT IN ('PIECE', 'FORFAIT') OR ${t.qtyMilli} % 1000 = 0)`),
    check("quote_lines_price", sql`${t.unitPriceCents} BETWEEN 0 AND 100000000`),
    check("quote_lines_vat", sql`${t.vatCategory} IN ${VAT_CATS} AND (${t.vatBp} IS NULL OR ${t.vatBp} BETWEEN 0 AND 10000)`),
    check("quote_lines_frozen", sql`(${t.vatBp} IS NULL) = (${t.lineTotalCents} IS NULL) AND (${t.lineTotalCents} IS NULL OR ${t.lineTotalCents} >= 0)`),
    index("quote_lines_org_item_idx").on(t.organizationId, t.catalogItemId),
  ],
);

/** Base HT et TVA par taux, figées à la signature (recopiées telles quelles sur le PDF, puis la facture). */
export const quoteVatTotals = pgTable(
  "quote_vat_totals",
  {
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    quoteId: uuid("quote_id").notNull(),
    vatBp: integer("vat_bp").notNull(),
    baseCents: bigint("base_cents", { mode: "number" }).notNull(),
    vatCents: bigint("vat_cents", { mode: "number" }).notNull(),
  },
  (t) => [
    primaryKey({ name: "quote_vat_totals_pk", columns: [t.quoteId, t.vatBp] }),
    foreignKey({ name: "quote_vat_totals_quote_same_org_fk", columns: [t.organizationId, t.quoteId], foreignColumns: [quotes.organizationId, quotes.id] }),
    check("quote_vat_totals_values", sql`${t.vatBp} BETWEEN 0 AND 10000 AND ${t.baseCents} >= 0 AND ${t.vatCents} >= 0`),
  ],
);

/** Dernier numéro de devis par entreprise et par année (Paris), verrouillé pendant la signature. */
export const quoteCounters = pgTable(
  "quote_counters",
  {
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    year: integer("year").notNull(),
    lastSeq: integer("last_seq").notNull(),
  },
  (t) => [primaryKey({ name: "quote_counters_pk", columns: [t.organizationId, t.year] }), check("quote_counters_values", sql`${t.year} BETWEEN 2000 AND 2999 AND ${t.lastSeq} >= 1`)],
);

/** PDF signé (ADR-016) : ajout seulement, empreinte SHA-256 des octets exacts conservés. */
export const quoteDocuments = pgTable(
  "quote_documents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    quoteId: uuid("quote_id").notNull(),
    pdf: bytea("pdf").notNull(),
    sha256: text("sha256").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("quote_documents_quote_uq").on(t.quoteId),
    foreignKey({ name: "quote_documents_quote_same_org_fk", columns: [t.organizationId, t.quoteId], foreignColumns: [quotes.organizationId, quotes.id] }),
    check("quote_documents_size", sql`octet_length(${t.pdf}) BETWEEN 100 AND 2097152`),
    check("quote_documents_sha256", sql`${t.sha256} ~ '^[0-9a-f]{64}$'`),
  ],
);

export const auditAction = pgEnum("audit_action", ["QUOTE_SIGNED", "QUOTE_ACCEPTED", "QUOTE_REFUSED", "QUOTE_CANCELLED", "QUOTE_REPLACED", "QUOTE_EMAILED", "INVOICE_ISSUED", "CREDIT_NOTE_ISSUED", "INVOICE_EMAILED", "INVOICE_PAYMENT_RECORDED", "INVOICE_PAYMENT_CANCELLED", "BANK_IMPORTED", "BANK_IMPORT_WITHDRAWN", "BANK_MATCHED", "BANK_UNMATCHED", "EINVOICE_ACTIVATION_STARTED", "EINVOICE_ACTIVATION_REFUSED", "EINVOICE_CONNECTED", "EINVOICE_DISCONNECTED", "RECEIVED_INVOICE_APPROVED", "RECEIVED_INVOICE_REFUSED", "RECEIVED_INVOICE_PAID", "EINVOICE_STATUS_UNBLOCKED", "EINVOICE_SENT", "EINVOICE_SEND_FAILED", "EINVOICE_PAYMENT_REPORTED", "EINVOICE_REPORT_SENT", "EINVOICE_REPORT_RETRIED", "INVOICE_REMINDED", "EXTERNAL_DOCUMENT_SIGNED", "DOCUMENT_EMAILED", "FOLDER_OPENED", "DEPOT_LINK_EMAILED", "PIECE_ACCEPTED", "PIECE_REDO", "FOLDER_FILE_ERASED", "CLIENT_ANONYMIZED"]);

/** Journal d'audit (CLAUDE.md §4, ADR-016) : ajout seulement, même pour le propriétaire de la base. Servira aussi à T2.3. */
export const auditLogs = pgTable(
  "audit_logs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    userId: uuid("user_id"),
    action: auditAction("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: uuid("entity_id").notNull(),
    sha256: text("sha256"),
    /** Empreinte de la version de départ (signature libre T3.3 : avant / après). */
    baseSha256: text("base_sha256"),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "audit_logs_user_same_org_fk", columns: [t.organizationId, t.userId], foreignColumns: [users.organizationId, users.id] }),
    check("audit_logs_entity", sql`${t.entityType} IN ('QUOTE', 'INVOICE', 'INVOICE_PAYMENT', 'BANK_IMPORT', 'BANK_MATCH', 'EINVOICE_CONNECTION', 'RECEIVED_INVOICE', 'EINVOICE_REPORT', 'EXTERNAL_DOCUMENT', 'FOLDER', 'FOLDER_PIECE', 'FOLDER_FILE', 'CLIENT')`),
    check("audit_logs_sha256", sql`(${t.sha256} IS NULL OR ${t.sha256} ~ '^[0-9a-f]{64}$') AND (${t.baseSha256} IS NULL OR ${t.baseSha256} ~ '^[0-9a-f]{64}$')`),
    check("audit_logs_external_signed", sql`${t.action}::text <> 'EXTERNAL_DOCUMENT_SIGNED' OR (${t.sha256} IS NOT NULL AND ${t.baseSha256} IS NOT NULL AND ${t.userId} IS NOT NULL)`),
    check("audit_logs_signed_has_hash", sql`${t.action} <> 'QUOTE_SIGNED' OR (${t.sha256} IS NOT NULL AND ${t.userId} IS NOT NULL)`),
    // Comparaison en texte : les valeurs d'énumération ajoutées par la même migration ne sont pas utilisables autrement.
    check("audit_logs_issued_has_hash", sql`${t.action}::text NOT IN ('INVOICE_ISSUED', 'CREDIT_NOTE_ISSUED') OR (${t.sha256} IS NOT NULL AND ${t.userId} IS NOT NULL)`),
    index("audit_logs_org_entity_idx").on(t.organizationId, t.entityType, t.entityId, t.at),
  ],
);
