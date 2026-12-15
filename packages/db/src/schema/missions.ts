import { sql } from "drizzle-orm";
import { check, date, foreignKey, index, integer, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { bytea } from "./bytea.js";
import { organizations } from "./organizations.js";
import { clients, quotes } from "./quotes.js";
import { users } from "./users.js";

/*
 * Missions et remontées terrain (T3.1, ADR-038). Une mission porte le libellé du métier (Chantier, Intervention,
 * Commande, Dossier). Le lieu et le contact sont recopiés du client ou du devis : le salarié ne lit jamais `clients`.
 * Remontées en ajout seulement (id créé par le téléphone, ADR-008) ; les octets sont à part (`field_report_contents`)
 * derrière un seul module de rangement, et peuvent être effacés par la purge (ADR-013) en gardant la ligne.
 * RLS forcée : dirigeant et tâches de fond dans leur entreprise ; salarié sur ses missions et ses envois (migration 0024).
 */

const noCtrl = (c: unknown, max: number) => sql`${c} IS NULL OR (char_length(${c}) BETWEEN 1 AND ${sql.raw(String(max))} AND ${c} !~ '[[:cntrl:]]')`;

export const missionStatus = pgEnum("mission_status", ["A_FAIRE", "COMMENCEE", "TERMINEE", "ANNULEE"]);
export const fieldReportKind = pgEnum("field_report_kind", ["PHOTO", "VOCAL"]);

export const missions = pgTable(
  "missions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    title: text("title").notNull(),
    clientId: uuid("client_id"),
    quoteId: uuid("quote_id"),
    place: text("place"),
    contactName: text("contact_name"),
    contactPhone: text("contact_phone"),
    scheduledOn: date("scheduled_on", { mode: "string" }),
    /** Heure de début (T4.1) : posée par le serveur depuis la date et l'heure locales du territoire. */
    startsAt: timestamp("starts_at", { withTimezone: true }),
    /** Durée en minutes, seulement avec une heure (15 à 1 440). */
    durationMinutes: integer("duration_minutes"),
    /** Dernier jour d'une mission à la journée sur plusieurs jours (60 jours au plus). */
    endsOn: date("ends_on", { mode: "string" }),
    /** 0 à 12 étapes de 1 à 120 caractères (CHECK écrit dans la migration). */
    steps: jsonb("steps").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    instructions: text("instructions"),
    status: missionStatus("status").notNull().default("A_FAIRE"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    createdBy: uuid("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("missions_org_id_uq").on(t.organizationId, t.id),
    foreignKey({ name: "missions_client_same_org_fk", columns: [t.organizationId, t.clientId], foreignColumns: [clients.organizationId, clients.id] }),
    foreignKey({ name: "missions_quote_same_org_fk", columns: [t.organizationId, t.quoteId], foreignColumns: [quotes.organizationId, quotes.id] }),
    foreignKey({ name: "missions_creator_same_org_fk", columns: [t.organizationId, t.createdBy], foreignColumns: [users.organizationId, users.id] }),
    check("missions_title", sql`char_length(${t.title}) BETWEEN 1 AND 120 AND ${t.title} !~ '[[:cntrl:]]'`),
    check("missions_place", sql`${t.place} IS NULL OR (char_length(${t.place}) BETWEEN 1 AND 300 AND ${t.place} !~ '[\\x01-\\x09\\x0b\\x0c\\x0e-\\x1f\\x7f-\\x9f]')`),
    check("missions_contact", sql`(${noCtrl(t.contactName, 80)}) AND (${noCtrl(t.contactPhone, 20)})`),
    check("missions_instructions", sql`${t.instructions} IS NULL OR (char_length(${t.instructions}) BETWEEN 1 AND 1000 AND ${t.instructions} !~ '[\\x01-\\x09\\x0b\\x0c\\x0e-\\x1f\\x7f-\\x9f]')`),
    check("missions_closed", sql`(${t.closedAt} IS NOT NULL) = (${t.status} IN ('TERMINEE', 'ANNULEE'))`),
    check("missions_started", sql`${t.status} NOT IN ('COMMENCEE', 'TERMINEE') OR ${t.startedAt} IS NOT NULL`),
    check("missions_time", sql`${t.startsAt} IS NULL OR ${t.scheduledOn} IS NOT NULL`),
    check("missions_duration", sql`${t.durationMinutes} IS NULL OR (${t.startsAt} IS NOT NULL AND ${t.durationMinutes} BETWEEN 15 AND 1440)`),
    check(
      "missions_ends_on",
      sql`${t.endsOn} IS NULL OR (${t.scheduledOn} IS NOT NULL AND ${t.startsAt} IS NULL AND ${t.endsOn} >= ${t.scheduledOn} AND ${t.endsOn} <= ${t.scheduledOn} + 60)`,
    ),
    index("missions_org_status_idx").on(t.organizationId, t.status),
  ],
);

export const missionAssignees = pgTable(
  "mission_assignees",
  {
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    missionId: uuid("mission_id").notNull(),
    userId: uuid("user_id").notNull(),
    assignedBy: uuid("assigned_by").notNull(),
    assignedAt: timestamp("assigned_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "mission_assignees_pk", columns: [t.missionId, t.userId] }),
    foreignKey({ name: "mission_assignees_mission_same_org_fk", columns: [t.organizationId, t.missionId], foreignColumns: [missions.organizationId, missions.id] }).onDelete("cascade"),
    foreignKey({ name: "mission_assignees_user_same_org_fk", columns: [t.organizationId, t.userId], foreignColumns: [users.organizationId, users.id] }),
    foreignKey({ name: "mission_assignees_by_same_org_fk", columns: [t.organizationId, t.assignedBy], foreignColumns: [users.organizationId, users.id] }),
    index("mission_assignees_user_idx").on(t.organizationId, t.userId),
  ],
);

/** Plafonds en base (garde-fou 3 de Nicolas) : photo 1,5 Mo, vocal 3 Mo et 2 minutes. */
export const MAX_PHOTO_BYTES = 1_572_864;
export const MAX_VOCAL_BYTES = 3_145_728;
export const MAX_VOCAL_MS = 120_000;

export const fieldReports = pgTable(
  "field_reports",
  {
    /** Créé par le téléphone (ADR-008) : un renvoi ne crée jamais de doublon. */
    id: uuid("id").primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    missionId: uuid("mission_id").notNull(),
    authorId: uuid("author_id").notNull(),
    kind: fieldReportKind("kind").notNull(),
    mime: text("mime").notNull(),
    byteSize: integer("byte_size").notNull(),
    durationMs: integer("duration_ms"),
    sha256: bytea("sha256").notNull(),
    capturedAt: timestamp("captured_at", { withTimezone: true }).notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    /** Posé une seule fois, avec l'effacement des octets (purge ADR-013). */
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("field_reports_org_id_uq").on(t.organizationId, t.id),
    foreignKey({ name: "field_reports_mission_same_org_fk", columns: [t.organizationId, t.missionId], foreignColumns: [missions.organizationId, missions.id] }),
    foreignKey({ name: "field_reports_author_same_org_fk", columns: [t.organizationId, t.authorId], foreignColumns: [users.organizationId, users.id] }),
    check("field_reports_sha256", sql`octet_length(${t.sha256}) = 32`),
    check(
      "field_reports_media",
      sql`coalesce((${t.kind} = 'PHOTO' AND ${t.mime} = 'image/jpeg' AND ${t.durationMs} IS NULL AND ${t.byteSize} BETWEEN 1 AND ${sql.raw(String(MAX_PHOTO_BYTES))})
       OR (${t.kind} = 'VOCAL' AND ${t.mime} IN ('audio/webm', 'audio/mp4', 'audio/ogg') AND ${t.durationMs} BETWEEN 1 AND ${sql.raw(String(MAX_VOCAL_MS))} AND ${t.byteSize} BETWEEN 1 AND ${sql.raw(String(MAX_VOCAL_BYTES))}), false)`,
    ),
    index("field_reports_mission_idx").on(t.organizationId, t.missionId, t.capturedAt),
  ],
);

/** Octets d'une remontée : lus et écrits seulement par le module de rangement (`media-store`). */
export const fieldReportContents = pgTable(
  "field_report_contents",
  {
    reportId: uuid("report_id").primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    content: bytea("content").notNull(),
  },
  (t) => [foreignKey({ name: "field_report_contents_report_same_org_fk", columns: [t.organizationId, t.reportId], foreignColumns: [fieldReports.organizationId, fieldReports.id] })],
);
