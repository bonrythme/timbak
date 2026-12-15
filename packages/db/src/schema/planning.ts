import { sql } from "drizzle-orm";
import { boolean, check, foreignKey, index, integer, pgTable, smallint, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { bytea } from "./bytea.js";
import { organizations } from "./organizations.js";

/*
 * Planning (T4.1 étape 1, ADR-044). Règles du planning, agendas lus par lien privé (adresse chiffrée, seules les heures
 * occupées sont copiées) et flux publié des missions. RLS forcée : dirigeant et tâches de fond de l'entreprise
 * seulement ; le salarié n'a aucune ligne (migration 0029).
 */

const orgRef = () =>
  uuid("organization_id")
    .notNull()
    .references(() => organizations.id);

/** Marges permises entre deux rendez-vous, en minutes. */
export const PLANNING_BUFFERS = [0, 15, 30, 45, 60, 90, 120] as const;

export const planningSettings = pgTable(
  "planning_settings",
  {
    organizationId: orgRef().primaryKey(),
    bufferMinutes: smallint("buffer_minutes").notNull().default(30),
    noticeDays: smallint("notice_days").notNull().default(1),
    parallelJobs: smallint("parallel_jobs").notNull().default(1),
    defaultDurationMinutes: smallint("default_duration_minutes").notNull().default(60),
    /** Pause facultative « HH:MM » : les deux ou aucune, début avant fin. */
    breakStart: text("break_start"),
    breakEnd: text("break_end"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("planning_settings_buffer", sql`${t.bufferMinutes} IN (0, 15, 30, 45, 60, 90, 120)`),
    check("planning_settings_notice", sql`${t.noticeDays} BETWEEN 0 AND 14`),
    check("planning_settings_parallel", sql`${t.parallelJobs} BETWEEN 1 AND 5`),
    check("planning_settings_duration", sql`${t.defaultDurationMinutes} BETWEEN 15 AND 1440`),
    check(
      "planning_settings_break",
      sql`(${t.breakStart} IS NULL AND ${t.breakEnd} IS NULL) OR coalesce(${t.breakStart} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND ${t.breakEnd} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND ${t.breakStart} < ${t.breakEnd}, false)`,
    ),
  ],
);

export const calendarSources = pgTable(
  "calendar_sources",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: orgRef(),
    kind: text("kind").notNull(),
    label: text("label").notNull(),
    /** Adresse privée de l'agenda, chiffrée (AES-256-GCM, entreprise en données associées). Jamais renvoyée. */
    urlSealed: bytea("url_sealed").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /** Dernière tentative de lecture. */
    refreshedAt: timestamp("refreshed_at", { withTimezone: true }),
    /** Dernière lecture réussie. */
    lastOkAt: timestamp("last_ok_at", { withTimezone: true }),
    /** Code court de la dernière erreur (jamais de texte venu du serveur lu). */
    lastError: text("last_error"),
    /** Occupations coupées à 5 000 lors de la dernière lecture. */
    truncated: boolean("truncated").notNull().default(false),
  },
  (t) => [
    uniqueIndex("calendar_sources_org_id_uq").on(t.organizationId, t.id),
    check("calendar_sources_kind", sql`${t.kind} IN ('GOOGLE', 'OUTLOOK')`),
    check("calendar_sources_label", sql`char_length(${t.label}) BETWEEN 1 AND 40 AND ${t.label} !~ '[[:cntrl:]]'`),
    check("calendar_sources_url", sql`octet_length(${t.urlSealed}) BETWEEN 29 AND 4096`),
    check(
      "calendar_sources_error",
      sql`${t.lastError} IS NULL OR ${t.lastError} IN ('INJOIGNABLE', 'TROP_GROS', 'PAS_UN_AGENDA', 'ADRESSE_REFUSEE', 'TROP_LENT', 'ILLISIBLE', 'CLE')`,
    ),
  ],
);

export const calendarBusy = pgTable(
  "calendar_busy",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: orgRef(),
    sourceId: uuid("source_id").notNull(),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    allDay: boolean("all_day").notNull().default(false),
  },
  (t) => [
    foreignKey({ name: "calendar_busy_source_same_org_fk", columns: [t.organizationId, t.sourceId], foreignColumns: [calendarSources.organizationId, calendarSources.id] }).onDelete(
      "cascade",
    ),
    check("calendar_busy_range", sql`${t.startsAt} < ${t.endsAt}`),
    index("calendar_busy_org_time_idx").on(t.organizationId, t.startsAt),
    index("calendar_busy_source_idx").on(t.sourceId),
  ],
);

export const agendaFeeds = pgTable(
  "agenda_feeds",
  {
    organizationId: orgRef().primaryKey(),
    keyVersion: integer("key_version").notNull().default(1),
    /** Empreinte SHA-256 (hex) du jeton courant : résolution en un accès indexé (ajustement 1 de Nicolas). */
    tokenSha256: text("token_sha256").notNull(),
    showTitles: boolean("show_titles").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("agenda_feeds_token_uq").on(t.tokenSha256),
    check("agenda_feeds_token", sql`${t.tokenSha256} ~ '^[0-9a-f]{64}$'`),
    check("agenda_feeds_key_version", sql`${t.keyVersion} >= 1`),
  ],
);
