import { sql } from "drizzle-orm";
import { boolean, check, date, foreignKey, index, integer, jsonb, pgTable, primaryKey, real, smallint, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { bytea } from "./bytea.js";
import { organizations } from "./organizations.js";
import { clients, quotes } from "./quotes.js";

/*
 * Demandes entrantes (T4.1 étape 2, ADR-045). Une demande arrive par le lien public de l'entreprise, par un email
 * transféré à son adresse de réception (Brevo) ou collée par le dirigeant. Ce qu'a écrit le client est une donnée
 * venue de l'extérieur, jamais une instruction. RLS forcée : dirigeant et tâches de fond de l'entreprise seulement ;
 * le salarié n'a aucune ligne (migration 0030). Écriture des entrées publiques sous SYSTEM après une résolution
 * minimale (`request_private.link_resolve`, `request_private.inbound_resolve`).
 */

const orgRef = () =>
  uuid("organization_id")
    .notNull()
    .references(() => organizations.id);

export const REQUEST_SOURCES = ["LIEN", "EMAIL", "COLLE"] as const;
export const REQUEST_STATUSES = ["NOUVELLE", "A_TRAITER", "TRAITEE", "IGNOREE"] as const;
export const REQUEST_READING_STATES = ["A_LIRE", "EN_COURS", "LUE", "A_LIRE_VOUS_MEME", "INDESIRABLE"] as const;
export const REQUEST_LIGHTS = ["VERT", "ORANGE", "ROUGE"] as const;
export const REQUEST_WISHED = ["ASAP", "SEMAINE", "MOIS", "DATE"] as const;

/** Lien de demande public : un par entreprise ; jeton HMAC recalculable (`key_version`), seule son empreinte est gardée. */
export const requestLinks = pgTable(
  "request_links",
  {
    organizationId: orgRef().primaryKey(),
    keyVersion: integer("key_version").notNull().default(1),
    tokenSha256: text("token_sha256").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("request_links_token_uq").on(t.tokenSha256),
    check("request_links_token", sql`${t.tokenSha256} ~ '^[0-9a-f]{64}$'`),
    check("request_links_key_version", sql`${t.keyVersion} >= 1`),
  ],
);

export const clientRequests = pgTable(
  "client_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: orgRef(),
    source: text("source").notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    /** Coordonnées données ou lues : jamais utilisées pour écrire au client avant la confirmation du dirigeant. */
    contactName: text("contact_name"),
    contactEmail: text("contact_email"),
    contactPhone: text("contact_phone"),
    contactAddress: text("contact_address"),
    contactConfirmed: boolean("contact_confirmed").notNull().default(false),
    /** Texte libre venu de l'extérieur (précisions, « Autre chose », corps de l'email). */
    wanted: text("wanted").notNull().default(""),
    /** Formulaire du lien : `{ items: [{ itemId, qty }], other }` (validé par Zod à l'écriture). */
    form: jsonb("form"),
    wishedKind: text("wished_kind").notNull().default("ASAP"),
    wishedDate: date("wished_date"),
    /** Période souhaitée, fixée à la réception. */
    wishedFrom: date("wished_from").notNull(),
    wishedTo: date("wished_to").notNull(),
    status: text("status").notNull().default("NOUVELLE"),
    readingState: text("reading_state").notNull(),
    readClaimedAt: timestamp("read_claimed_at", { withTimezone: true }),
    nextRetryAt: timestamp("next_retry_at", { withTimezone: true }),
    readAttempts: smallint("read_attempts").notNull().default(0),
    /** Lecture de l'assistant (sortie Zod validée) ; aucun prix. */
    reading: jsonb("reading"),
    light: text("light"),
    lightDetail: jsonb("light_detail"),
    quoteId: uuid("quote_id"),
    clientId: uuid("client_id"),
    attachmentsCount: smallint("attachments_count").notNull().default(0),
    spamScore: real("spam_score"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("client_requests_org_id_uq").on(t.organizationId, t.id),
    index("client_requests_org_received_idx").on(t.organizationId, t.receivedAt),
    index("client_requests_reading_idx").on(t.readingState).where(sql`${t.readingState} IN ('A_LIRE', 'EN_COURS')`),
    foreignKey({ name: "client_requests_quote_same_org_fk", columns: [t.organizationId, t.quoteId], foreignColumns: [quotes.organizationId, quotes.id] }),
    foreignKey({ name: "client_requests_client_same_org_fk", columns: [t.organizationId, t.clientId], foreignColumns: [clients.organizationId, clients.id] }),
    check("client_requests_source", sql`${t.source} IN ('LIEN', 'EMAIL', 'COLLE')`),
    check("client_requests_status", sql`${t.status} IN ('NOUVELLE', 'A_TRAITER', 'TRAITEE', 'IGNOREE')`),
    check("client_requests_reading_state", sql`${t.readingState} IN ('A_LIRE', 'EN_COURS', 'LUE', 'A_LIRE_VOUS_MEME', 'INDESIRABLE')`),
    check("client_requests_light", sql`${t.light} IS NULL OR ${t.light} IN ('VERT', 'ORANGE', 'ROUGE')`),
    check("client_requests_wished", sql`${t.wishedKind} IN ('ASAP', 'SEMAINE', 'MOIS', 'DATE') AND (${t.wishedKind} = 'DATE') = (${t.wishedDate} IS NOT NULL) AND ${t.wishedFrom} <= ${t.wishedTo}`),
    check(
      "client_requests_contact",
      sql`coalesce(char_length(${t.contactName}), 0) <= 120 AND coalesce(char_length(${t.contactEmail}), 0) <= 254 AND coalesce(char_length(${t.contactPhone}), 0) <= 30 AND coalesce(char_length(${t.contactAddress}), 0) <= 300`,
    ),
    check("client_requests_wanted", sql`char_length(${t.wanted}) <= 20000`),
    check("client_requests_sizes", sql`(${t.form} IS NULL OR octet_length(${t.form}::text) <= 16384) AND (${t.reading} IS NULL OR octet_length(${t.reading}::text) <= 32768) AND (${t.lightDetail} IS NULL OR octet_length(${t.lightDetail}::text) <= 32768)`),
    check("client_requests_counts", sql`${t.readAttempts} BETWEEN 0 AND 10 AND ${t.attachmentsCount} BETWEEN 0 AND 1000`),
    check("client_requests_claim", sql`(${t.readingState} = 'EN_COURS') = (${t.readClaimedAt} IS NOT NULL)`),
  ],
);

/** Compteurs du jour (date locale du territoire) : envois du lien, emails reçus, lectures automatiques. */
export const requestDailyCounts = pgTable(
  "request_daily_counts",
  {
    organizationId: orgRef(),
    day: date("day").notNull(),
    linkCount: smallint("link_count").notNull().default(0),
    emailCount: smallint("email_count").notNull().default(0),
    readingCount: smallint("reading_count").notNull().default(0),
  },
  (t) => [primaryKey({ name: "request_daily_counts_pk", columns: [t.organizationId, t.day] }), check("request_daily_counts_range", sql`${t.linkCount} BETWEEN 0 AND 1000 AND ${t.emailCount} BETWEEN 0 AND 1000 AND ${t.readingCount} BETWEEN 0 AND 1000`)],
);

/** Adresse de transfert : empreinte du jeton + copie chiffrée (AES-256-GCM, entreprise en données associées). */
export const inboundAddresses = pgTable(
  "inbound_addresses",
  {
    organizationId: orgRef().primaryKey(),
    tokenSha256: text("token_sha256").notNull(),
    sealed: bytea("sealed").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("inbound_addresses_token_uq").on(t.tokenSha256),
    check("inbound_addresses_token", sql`${t.tokenSha256} ~ '^[0-9a-f]{64}$'`),
    check("inbound_addresses_sealed", sql`octet_length(${t.sealed}) BETWEEN 29 AND 512`),
  ],
);

/** Adresses (en plus des dirigeants) qui peuvent transférer : 3 au plus, en minuscules. */
export const inboundSenders = pgTable(
  "inbound_senders",
  {
    organizationId: orgRef(),
    email: text("email").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "inbound_senders_pk", columns: [t.organizationId, t.email] }),
    check("inbound_senders_email", sql`char_length(${t.email}) BETWEEN 3 AND 254 AND ${t.email} = lower(btrim(${t.email})) AND ${t.email} LIKE '%_@_%'`),
  ],
);

/** Email reçu, réduit aux champs utiles ; effacé à 30 jours. Le lien vers la demande (même entreprise) est posé en SQL. */
export const inboundEmails = pgTable(
  "inbound_emails",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: orgRef(),
    messageId: text("message_id").notNull(),
    raw: jsonb("raw"),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    requestId: uuid("request_id"),
  },
  (t) => [
    uniqueIndex("inbound_emails_message_uq").on(t.organizationId, t.messageId),
    check("inbound_emails_message", sql`char_length(${t.messageId}) BETWEEN 1 AND 998`),
    check("inbound_emails_raw", sql`${t.raw} IS NULL OR octet_length(${t.raw}::text) <= 262144`),
  ],
);
