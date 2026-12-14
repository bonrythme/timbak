import { sql } from "drizzle-orm";
import { bigint, boolean, check, date, foreignKey, index, integer, jsonb, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { bytea } from "./bytea.js";
import { organizations } from "./organizations.js";
import { invoicePayments, invoices } from "./invoices.js";
import { users } from "./users.js";

/*
 * Factures électroniques (T2.4 étape 3a, ADR-032) : branchement à la plateforme agréée, factures fournisseurs reçues,
 * statuts envoyés. Tables d'entreprise : RLS forcée, bonne entreprise ET rôle `ADMIN` ou `SYSTEM` (la tâche de fond
 * lit et écrit), migration 0016. Le salarié ne lit rien. Fichiers, TVA et statuts lus : ajout seulement.
 * Les seules lectures hors entreprise passent par le schéma `einvoice_private` (oui/non, jamais de donnée).
 */

const noCtrl = (c: unknown, max: number) => sql`${c} IS NULL OR (char_length(${c}) BETWEEN 1 AND ${sql.raw(String(max))} AND ${c} !~ '[[:cntrl:]]')`;

export const einvoiceEnv = pgEnum("einvoice_env", ["SANDBOX", "PRODUCTION"]);
export const einvoiceConnectionState = pgEnum("einvoice_connection_state", ["EN_VERIFICATION", "NON_INSCRIT", "ACTIF", "A_RECONNECTER", "DEBRANCHE"]);
export const receivedInvoiceState = pgEnum("received_invoice_state", ["A_REGARDER", "VALIDEE", "PAYEE", "REFUSEE", "ANCIENNE"]);
export const receivedFileKind = pgEnum("received_file_kind", ["ORIGINAL", "LISIBLE"]);
export const einvoiceStatusKind = pgEnum("einvoice_status_kind", ["VALIDEE", "PAYEE", "REFUSEE"]);
export const einvoiceRequestState = pgEnum("einvoice_request_state", ["EN_ATTENTE", "ANNULEE", "ENVOYEE", "REFUSEE_PAR_PLATEFORME", "INCERTAINE"]);

/** Branchement d'une entreprise : une ligne par entreprise et par SIREN dans tout Timbak, jamais supprimée. */
export const einvoiceConnections = pgTable(
  "einvoice_connections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    siren: text("siren").notNull(),
    env: einvoiceEnv("env").notNull(),
    platformCompanyId: bigint("platform_company_id", { mode: "number" }),
    /** Jetons chiffrés (AES-256-GCM, entreprise en données associées) ; effacés au débranchement. */
    tokenCiphertext: bytea("token_ciphertext"),
    state: einvoiceConnectionState("state").notNull(),
    invoiceCursor: bigint("invoice_cursor", { mode: "number" }),
    eventCursor: bigint("event_cursor", { mode: "number" }),
    /** Nos factures envoyées déjà lues (3b) ; les événements restent un seul flux (`event_cursor`). */
    outInvoiceCursor: bigint("out_invoice_cursor", { mode: "number" }),
    /** 3c : dernier régime de TVA envoyé à la plateforme (`monthly`, `quarterly`, `vat_exemption`) et option débits. */
    pushedVatRegime: text("pushed_vat_regime"),
    pushedVatOnDebits: boolean("pushed_vat_on_debits"),
    /** 3c : dernière transmission à l'administration lue chez la plateforme. */
    reportsCursor: bigint("reports_cursor", { mode: "number" }),
    /** Première activation : les factures reçues avant arrivent « déjà traitées avant Timbak ». */
    activatedAt: timestamp("activated_at", { withTimezone: true }).notNull(),
    lastSyncAt: timestamp("last_sync_at", { withTimezone: true }),
    lastSyncRequestedAt: timestamp("last_sync_requested_at", { withTimezone: true }),
    connectedBy: uuid("connected_by").notNull(),
    connectedAt: timestamp("connected_at", { withTimezone: true }).notNull(),
    disconnectedAt: timestamp("disconnected_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("einvoice_connections_org_uq").on(t.organizationId),
    uniqueIndex("einvoice_connections_org_id_uq").on(t.organizationId, t.id),
    // Un SIREN n'a qu'une ligne dans tout Timbak, débranchée comprise (ajustement de Nicolas, 14/12).
    uniqueIndex("einvoice_connections_siren_uq").on(t.siren),
    foreignKey({ name: "einvoice_connections_user_same_org_fk", columns: [t.organizationId, t.connectedBy], foreignColumns: [users.organizationId, users.id] }),
    check("einvoice_connections_siren", sql`${t.siren} ~ '^[0-9]{9}$'`),
    check("einvoice_connections_cursors", sql`(${t.invoiceCursor} IS NULL OR ${t.invoiceCursor} >= 1) AND (${t.eventCursor} IS NULL OR ${t.eventCursor} >= 1)`),
    check("einvoice_connections_out_cursor", sql`${t.outInvoiceCursor} IS NULL OR ${t.outInvoiceCursor} >= 1`),
    check("einvoice_connections_token", sql`(${t.state} = 'DEBRANCHE') = (${t.tokenCiphertext} IS NULL) AND (${t.state} = 'DEBRANCHE') = (${t.disconnectedAt} IS NOT NULL)`),
    check("einvoice_connections_token_size", sql`${t.tokenCiphertext} IS NULL OR octet_length(${t.tokenCiphertext}) BETWEEN 29 AND 16384`),
  ],
);

/** Liens d'activation : usage unique, 10 minutes, empreinte du `state` seulement (verrou du contrôle d'identité). */
export const einvoiceActivationLinks = pgTable(
  "einvoice_activation_links",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    siren: text("siren").notNull(),
    stateHash: text("state_hash").notNull(),
    /** Vérificateur PKCE chiffré comme les jetons. */
    verifierCiphertext: bytea("verifier_ciphertext").notNull(),
    userId: uuid("user_id").notNull(),
    sessionId: uuid("session_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("einvoice_activation_links_state_uq").on(t.stateHash),
    foreignKey({ name: "einvoice_activation_links_user_same_org_fk", columns: [t.organizationId, t.userId], foreignColumns: [users.organizationId, users.id] }),
    check("einvoice_activation_links_siren", sql`${t.siren} ~ '^[0-9]{9}$'`),
    check("einvoice_activation_links_hash", sql`${t.stateHash} ~ '^[0-9a-f]{64}$'`),
    check("einvoice_activation_links_expiry", sql`${t.expiresAt} > ${t.createdAt} AND ${t.expiresAt} <= ${t.createdAt} + interval '10 minutes'`),
    check("einvoice_activation_links_verifier", sql`octet_length(${t.verifierCiphertext}) BETWEEN 29 AND 1024`),
    index("einvoice_activation_links_siren_idx").on(t.siren, t.expiresAt),
    index("einvoice_activation_links_org_day_idx").on(t.organizationId, t.createdAt),
  ],
);

/** Facture fournisseur reçue : champs recopiés figés, seul l'état local bouge. */
export const receivedInvoices = pgTable(
  "received_invoices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    platformInvoiceId: bigint("platform_invoice_id", { mode: "number" }).notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull(),
    isCreditNote: boolean("is_credit_note").notNull(),
    sellerName: text("seller_name"),
    sellerSiren: text("seller_siren"),
    number: text("number"),
    issueDate: date("issue_date", { mode: "string" }),
    dueDate: date("due_date", { mode: "string" }),
    currency: text("currency"),
    totalHtCents: bigint("total_ht_cents", { mode: "number" }),
    totalVatCents: bigint("total_vat_cents", { mode: "number" }),
    totalTtcCents: bigint("total_ttc_cents", { mode: "number" }),
    amountsToCheck: boolean("amounts_to_check").notNull(),
    state: receivedInvoiceState("state").notNull(),
    stateChangedAt: timestamp("state_changed_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("received_invoices_org_id_uq").on(t.organizationId, t.id),
    uniqueIndex("received_invoices_platform_uq").on(t.organizationId, t.platformInvoiceId),
    check("received_invoices_texts", sql`(${noCtrl(t.sellerName, 200)}) AND (${noCtrl(t.number, 100)})`),
    check("received_invoices_siren", sql`${t.sellerSiren} IS NULL OR ${t.sellerSiren} ~ '^[0-9]{9}$'`),
    check("received_invoices_currency", sql`${t.currency} IS NULL OR ${t.currency} ~ '^[A-Z]{3}$'`),
    check(
      "received_invoices_amounts",
      sql`(${t.totalHtCents} IS NULL OR abs(${t.totalHtCents}) <= 100000000000) AND (${t.totalVatCents} IS NULL OR abs(${t.totalVatCents}) <= 100000000000) AND (${t.totalTtcCents} IS NULL OR abs(${t.totalTtcCents}) <= 100000000000)`,
    ),
    index("received_invoices_org_state_idx").on(t.organizationId, t.state, t.receivedAt),
  ],
);

/** Fichier d'origine et PDF lisible, 10 ans. Le lisible identique à l'origine n'est pas recopié (contenu vide). */
export const receivedInvoiceFiles = pgTable(
  "received_invoice_files",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    invoiceId: uuid("invoice_id").notNull(),
    kind: receivedFileKind("kind").notNull(),
    content: bytea("content"),
    mediaType: text("media_type").notNull(),
    sha256: text("sha256").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("received_invoice_files_kind_uq").on(t.invoiceId, t.kind),
    foreignKey({ name: "received_invoice_files_invoice_same_org_fk", columns: [t.organizationId, t.invoiceId], foreignColumns: [receivedInvoices.organizationId, receivedInvoices.id] }),
    check("received_invoice_files_content", sql`(${t.kind} = 'ORIGINAL' AND ${t.content} IS NOT NULL) OR ${t.kind} = 'LISIBLE'`),
    check("received_invoice_files_size", sql`${t.content} IS NULL OR octet_length(${t.content}) BETWEEN 1 AND 10485760`),
    check("received_invoice_files_type", sql`${t.mediaType} IN ('application/pdf', 'application/xml')`),
    check("received_invoice_files_sha256", sql`${t.sha256} ~ '^[0-9a-f]{64}$'`),
  ],
);

/** TVA par taux d'une facture reçue (servira à la TVA déductible). */
export const receivedInvoiceVat = pgTable(
  "received_invoice_vat",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    invoiceId: uuid("invoice_id").notNull(),
    rateBp: integer("rate_bp").notNull(),
    baseCents: bigint("base_cents", { mode: "number" }).notNull(),
    vatCents: bigint("vat_cents", { mode: "number" }).notNull(),
  },
  (t) => [
    foreignKey({ name: "received_invoice_vat_invoice_same_org_fk", columns: [t.organizationId, t.invoiceId], foreignColumns: [receivedInvoices.organizationId, receivedInvoices.id] }),
    check("received_invoice_vat_values", sql`${t.rateBp} BETWEEN 0 AND 10000 AND abs(${t.baseCents}) <= 100000000000 AND abs(${t.vatCents}) <= 100000000000`),
    index("received_invoice_vat_invoice_idx").on(t.organizationId, t.invoiceId),
  ],
);

/** Statuts lus chez la plateforme (les nôtres compris, une fois passés). */
export const einvoiceEvents = pgTable(
  "einvoice_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    invoiceId: uuid("invoice_id").notNull(),
    platformEventId: bigint("platform_event_id", { mode: "number" }).notNull(),
    statusCode: text("status_code").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("einvoice_events_platform_uq").on(t.organizationId, t.platformEventId),
    foreignKey({ name: "einvoice_events_invoice_same_org_fk", columns: [t.organizationId, t.invoiceId], foreignColumns: [receivedInvoices.organizationId, receivedInvoices.id] }),
    check("einvoice_events_code", sql`${t.statusCode} ~ '^[a-z]{2,4}:[a-z0-9_]{1,40}$'`),
    index("einvoice_events_invoice_idx").on(t.organizationId, t.invoiceId),
  ],
);

/** Demandes d'envoi de statut : réveil à 5 s, un seul essai (comme ADR-022). */
export const einvoiceStatusRequests = pgTable(
  "einvoice_status_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    invoiceId: uuid("invoice_id").notNull(),
    kind: einvoiceStatusKind("kind").notNull(),
    reasonCode: text("reason_code"),
    note: text("note"),
    paidOn: date("paid_on", { mode: "string" }),
    state: einvoiceRequestState("state").notNull(),
    platformEventId: bigint("platform_event_id", { mode: "number" }),
    requestedBy: uuid("requested_by").notNull(),
    requestedAt: timestamp("requested_at", { withTimezone: true }).notNull(),
    executeAt: timestamp("execute_at", { withTimezone: true }).notNull(),
    settledAt: timestamp("settled_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("einvoice_status_requests_org_id_uq").on(t.organizationId, t.id),
    uniqueIndex("einvoice_status_requests_open_uq").on(t.invoiceId).where(sql`${t.state} IN ('EN_ATTENTE', 'INCERTAINE')`),
    foreignKey({ name: "einvoice_status_requests_invoice_same_org_fk", columns: [t.organizationId, t.invoiceId], foreignColumns: [receivedInvoices.organizationId, receivedInvoices.id] }),
    foreignKey({ name: "einvoice_status_requests_user_same_org_fk", columns: [t.organizationId, t.requestedBy], foreignColumns: [users.organizationId, users.id] }),
    check(
      "einvoice_status_requests_kind",
      sql`CASE ${t.kind}::text
            WHEN 'REFUSEE' THEN ${t.reasonCode} IS NOT NULL AND ${t.reasonCode} ~ '^[A-Z_]{3,40}$' AND ${t.paidOn} IS NULL
            WHEN 'PAYEE' THEN ${t.paidOn} IS NOT NULL AND ${t.reasonCode} IS NULL
            ELSE ${t.reasonCode} IS NULL AND ${t.paidOn} IS NULL
          END`,
    ),
    check("einvoice_status_requests_note", sql`(${noCtrl(t.note, 200)}) AND (${t.note} IS NULL OR ${t.kind}::text = 'REFUSEE')`),
    check("einvoice_status_requests_settled", sql`(${t.state}::text = 'EN_ATTENTE') = (${t.settledAt} IS NULL)`),
    index("einvoice_status_requests_due_idx").on(t.state, t.executeAt),
  ],
);

/*
 * T2.4 étape 3b (ADR-033) : envoi de nos factures par la plateforme, statuts lus, « Encaissée ». Migration 0017.
 * Mêmes règles : RLS forcée, dirigeant ou tâche de fond, clés composées (organization_id, …) (ADR-019).
 */
export const einvoiceOutgoingState = pgEnum("einvoice_outgoing_state", ["EN_ATTENTE", "ANNULE", "INCERTAIN", "DEPOSEE", "PAS_ENVOYEE"]);

/** Un essai de dépôt d'une facture émise. Un seul dépôt réussi par facture ; un seul essai vivant. */
export const einvoiceOutgoing = pgTable(
  "einvoice_outgoing",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    invoiceId: uuid("invoice_id").notNull(),
    state: einvoiceOutgoingState("state").notNull(),
    executeAt: timestamp("execute_at", { withTimezone: true }).notNull(),
    platformInvoiceId: bigint("platform_invoice_id", { mode: "number" }),
    /** Raison en phrase simple (jamais le texte brut de la plateforme). */
    failure: text("failure"),
    requestedBy: uuid("requested_by").notNull(),
    requestedAt: timestamp("requested_at", { withTimezone: true }).notNull(),
    settledAt: timestamp("settled_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("einvoice_outgoing_org_id_uq").on(t.organizationId, t.id),
    uniqueIndex("einvoice_outgoing_deposited_uq").on(t.invoiceId).where(sql`${t.state} = 'DEPOSEE'`),
    uniqueIndex("einvoice_outgoing_open_uq").on(t.invoiceId).where(sql`${t.state} IN ('EN_ATTENTE', 'INCERTAIN')`),
    uniqueIndex("einvoice_outgoing_platform_uq").on(t.organizationId, t.platformInvoiceId),
    foreignKey({ name: "einvoice_outgoing_invoice_same_org_fk", columns: [t.organizationId, t.invoiceId], foreignColumns: [invoices.organizationId, invoices.id] }),
    foreignKey({ name: "einvoice_outgoing_user_same_org_fk", columns: [t.organizationId, t.requestedBy], foreignColumns: [users.organizationId, users.id] }),
    check("einvoice_outgoing_settled", sql`(${t.state}::text = 'EN_ATTENTE') = (${t.settledAt} IS NULL)`),
    check("einvoice_outgoing_platform", sql`(${t.state}::text = 'DEPOSEE') = (${t.platformInvoiceId} IS NOT NULL)`),
    check("einvoice_outgoing_failure", sql`(${t.failure} IS NULL OR ${t.state}::text = 'PAS_ENVOYEE') AND (${noCtrl(t.failure, 300)})`),
    index("einvoice_outgoing_due_idx").on(t.organizationId, t.state, t.executeAt),
  ],
);

/** Fichier officiel rendu par la plateforme, gardé avant le dépôt. 10 ans, ajout seulement. */
export const einvoiceOutgoingFiles = pgTable(
  "einvoice_outgoing_files",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    outgoingId: uuid("outgoing_id").notNull(),
    content: bytea("content").notNull(),
    sha256: text("sha256").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("einvoice_outgoing_files_outgoing_uq").on(t.outgoingId),
    foreignKey({ name: "einvoice_outgoing_files_outgoing_same_org_fk", columns: [t.organizationId, t.outgoingId], foreignColumns: [einvoiceOutgoing.organizationId, einvoiceOutgoing.id] }),
    check("einvoice_outgoing_files_size", sql`octet_length(${t.content}) BETWEEN 1 AND 10485760`),
    check("einvoice_outgoing_files_sha256", sql`${t.sha256} ~ '^[0-9a-f]{64}$'`),
  ],
);

/** Statuts lus pour nos factures envoyées, ajout seulement. */
export const einvoiceOutgoingEvents = pgTable(
  "einvoice_outgoing_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    invoiceId: uuid("invoice_id").notNull(),
    platformEventId: bigint("platform_event_id", { mode: "number" }).notNull(),
    statusCode: text("status_code").notNull(),
    reasonCode: text("reason_code"),
    note: text("note"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("einvoice_outgoing_events_platform_uq").on(t.organizationId, t.platformEventId),
    foreignKey({ name: "einvoice_outgoing_events_invoice_same_org_fk", columns: [t.organizationId, t.invoiceId], foreignColumns: [invoices.organizationId, invoices.id] }),
    check("einvoice_outgoing_events_code", sql`${t.statusCode} ~ '^[a-z]{2,4}:[a-z0-9_-]{1,60}$'`),
    check("einvoice_outgoing_events_reason", sql`${t.reasonCode} IS NULL OR ${t.reasonCode} ~ '^[A-Za-z0-9_]{1,40}$'`),
    check("einvoice_outgoing_events_note", noCtrl(t.note, 500)),
    index("einvoice_outgoing_events_invoice_idx").on(t.organizationId, t.invoiceId),
  ],
);

/** « Encaissée » (fr:212) : un par paiement noté, un seul essai. */
export const einvoicePaymentReports = pgTable(
  "einvoice_payment_reports",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    paymentId: uuid("payment_id").notNull(),
    invoiceId: uuid("invoice_id").notNull(),
    amountCents: bigint("amount_cents", { mode: "number" }).notNull(),
    paidOn: date("paid_on", { mode: "string" }).notNull(),
    state: einvoiceRequestState("state").notNull(),
    platformEventId: bigint("platform_event_id", { mode: "number" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    settledAt: timestamp("settled_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("einvoice_payment_reports_org_id_uq").on(t.organizationId, t.id),
    uniqueIndex("einvoice_payment_reports_payment_uq").on(t.paymentId),
    foreignKey({ name: "einvoice_payment_reports_payment_same_org_fk", columns: [t.organizationId, t.paymentId], foreignColumns: [invoicePayments.organizationId, invoicePayments.id] }),
    foreignKey({ name: "einvoice_payment_reports_invoice_same_org_fk", columns: [t.organizationId, t.invoiceId], foreignColumns: [invoices.organizationId, invoices.id] }),
    check("einvoice_payment_reports_amount", sql`${t.amountCents} BETWEEN 1 AND 10000000000`),
    check("einvoice_payment_reports_settled", sql`(${t.state}::text = 'EN_ATTENTE') = (${t.settledAt} IS NULL)`),
    index("einvoice_payment_reports_due_idx").on(t.organizationId, t.state),
  ],
);

/**
 * Copie figée d'une facture émise (celle qui a servi au PDF), écrite dans la transaction d'émission : le dépôt
 * fabrique les données officielles depuis elle, jamais depuis l'état courant. Ajout seulement, 10 ans.
 */
export const einvoiceInvoiceData = pgTable(
  "einvoice_invoice_data",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    invoiceId: uuid("invoice_id").notNull(),
    frozen: jsonb("frozen").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("einvoice_invoice_data_invoice_uq").on(t.invoiceId),
    foreignKey({ name: "einvoice_invoice_data_invoice_same_org_fk", columns: [t.organizationId, t.invoiceId], foreignColumns: [invoices.organizationId, invoices.id] }),
    check("einvoice_invoice_data_size", sql`octet_length(${t.frozen}::text) BETWEEN 2 AND 1048576`),
  ],
);

/*
 * T2.4 étape 3c (ADR-034) : déclarations à l'administration par la plateforme (ventes aux particuliers et leurs
 * encaissements, totaux par jour). Migration 0020. Chaque élément (facture, recette, paiement…) n'est rattaché qu'à
 * un seul envoi ; un envoi garde le corps exact parti ; rien n'est jamais réécrit (corrections en négatif).
 */
export const einvoiceReportKind = pgEnum("einvoice_report_kind", ["TRANSACTIONS", "PAIEMENTS"]);
export const einvoiceReportState = pgEnum("einvoice_report_state", ["EN_ATTENTE", "INCERTAIN", "ENVOYE", "REFUSE"]);
export const einvoiceReportSource = pgEnum("einvoice_report_source", ["FACTURE", "RECETTE", "PAIEMENT", "ANNULATION_PAIEMENT", "REMBOURSEMENT"]);

/** Un envoi de totaux par jour à la plateforme. */
export const einvoiceReports = pgTable(
  "einvoice_reports",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    kind: einvoiceReportKind("kind").notNull(),
    state: einvoiceReportState("state").notNull(),
    /** Corps exact envoyé (liste des totaux du jour), figé. */
    payload: jsonb("payload").notNull(),
    /** Totaux par jour pour l'écran (centimes), figés. */
    days: jsonb("days").notNull(),
    attempts: integer("attempts").notNull().default(0),
    /** Identifiants rendus par la plateforme. */
    platformIds: jsonb("platform_ids"),
    failure: text("failure"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    settledAt: timestamp("settled_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("einvoice_reports_org_id_uq").on(t.organizationId, t.id),
    uniqueIndex("einvoice_reports_org_id_kind_uq").on(t.organizationId, t.id, t.kind),
    check("einvoice_reports_payload", sql`jsonb_typeof(${t.payload}) = 'array' AND jsonb_array_length(${t.payload}) BETWEEN 1 AND 1000 AND jsonb_typeof(${t.days}) = 'array'`),
    check("einvoice_reports_ids", sql`(${t.state}::text = 'ENVOYE') = (${t.platformIds} IS NOT NULL) AND (${t.platformIds} IS NULL OR jsonb_typeof(${t.platformIds}) = 'array')`),
    check("einvoice_reports_failure", sql`(${t.failure} IS NULL OR ${t.state}::text = 'REFUSE') AND (${noCtrl(t.failure, 300)})`),
    check("einvoice_reports_attempts", sql`${t.attempts} BETWEEN 0 AND 100`),
    index("einvoice_reports_state_idx").on(t.organizationId, t.state),
  ],
);

/** Élément déclaré : rattaché à un seul envoi, pour toujours (jamais déclaré deux fois). Ajout seulement. */
export const einvoiceReportItems = pgTable(
  "einvoice_report_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    reportId: uuid("report_id").notNull(),
    /** Sorte de l'envoi : une recette sans facture part une fois dans chaque sorte (vente et encaissement). */
    kind: einvoiceReportKind("kind").notNull(),
    source: einvoiceReportSource("source").notNull(),
    sourceId: uuid("source_id").notNull(),
    day: date("day", { mode: "string" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("einvoice_report_items_source_uq").on(t.organizationId, t.kind, t.source, t.sourceId),
    foreignKey({ name: "einvoice_report_items_report_same_org_fk", columns: [t.organizationId, t.reportId, t.kind], foreignColumns: [einvoiceReports.organizationId, einvoiceReports.id, einvoiceReports.kind] }),
    index("einvoice_report_items_report_idx").on(t.organizationId, t.reportId),
  ],
);

/** Transmissions à l'administration lues chez la plateforme (état et dates seulement). */
export const einvoicePlatformReportings = pgTable(
  "einvoice_platform_reportings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    platformId: bigint("platform_id", { mode: "number" }).notNull(),
    kind: einvoiceReportKind("kind").notNull(),
    startPeriod: date("start_period", { mode: "string" }).notNull(),
    endPeriod: date("end_period", { mode: "string" }).notNull(),
    lastStatus: text("last_status").notNull(),
    statusAt: timestamp("status_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("einvoice_platform_reportings_platform_uq").on(t.organizationId, t.platformId),
    check("einvoice_platform_reportings_status", sql`${t.lastStatus} ~ '^[a-z]{2,4}:[a-z0-9_-]{1,60}$'`),
    check("einvoice_platform_reportings_period", sql`${t.startPeriod} <= ${t.endPeriod}`),
  ],
);
