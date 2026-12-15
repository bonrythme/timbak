import { sql } from "drizzle-orm";
import { boolean, check, foreignKey, index, integer, pgTable, smallint, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { catalogItems } from "./catalog.js";
import { fieldReports, missions } from "./missions.js";
import { organizations } from "./organizations.js";
import { users } from "./users.js";

/*
 * Vocaux du terrain mis par écrit et rangés (T3.2 étape 2, ADR-040). Le dirigeant lit et décide ; les tâches de fond
 * écrivent ; le salarié ne voit aucune ligne (exigence de Nicolas). RLS forcée et déclencheurs : migration 0026.
 * Les essais sont comptés ici (et non par la file) : une prise est protégée contre deux exécutions et reprise au bout
 * de 10 minutes ; `next_retry_at` fait respecter les délais d'attente, y compris par le rattrapage.
 */

export const fieldReportTranscripts = pgTable(
  "field_report_transcripts",
  {
    reportId: uuid("report_id").primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    status: text("status").$type<"A_FAIRE" | "EN_COURS" | "FAITE" | "ECHEC">().notNull().default("A_FAIRE"),
    text: text("text"),
    attempts: smallint("attempts").notNull().default(0),
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    nextRetryAt: timestamp("next_retry_at", { withTimezone: true }),
    transcribedAt: timestamp("transcribed_at", { withTimezone: true }),
    manualRetryAt: timestamp("manual_retry_at", { withTimezone: true }),
    audioSeconds: integer("audio_seconds"),
    failure: text("failure").$type<"TROP_LONG" | "REFUS" | "INDISPONIBLE" | "DELAI">(),
    routeStatus: text("route_status").$type<"A_FAIRE" | "EN_COURS" | "FAITE" | "ECHEC">(),
    routeAttempts: smallint("route_attempts").notNull().default(0),
    routeClaimedAt: timestamp("route_claimed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("field_report_transcripts_org_id_uq").on(t.organizationId, t.reportId),
    foreignKey({ name: "field_report_transcripts_report_same_org_fk", columns: [t.organizationId, t.reportId], foreignColumns: [fieldReports.organizationId, fieldReports.id] }),
    check("field_report_transcripts_status", sql`${t.status} IN ('A_FAIRE', 'EN_COURS', 'FAITE', 'ECHEC')`),
    check("field_report_transcripts_text", sql`(${t.text} IS NOT NULL) = (${t.status} = 'FAITE') AND (${t.text} IS NULL OR char_length(${t.text}) <= 20000)`),
    check("field_report_transcripts_attempts", sql`${t.attempts} BETWEEN 0 AND 3 AND ${t.routeAttempts} BETWEEN 0 AND 3`),
    check("field_report_transcripts_failure", sql`(${t.failure} IS NULL OR ${t.failure} IN ('TROP_LONG', 'REFUS', 'INDISPONIBLE', 'DELAI')) AND (${t.failure} IS NULL OR ${t.status} = 'ECHEC')`),
    check(
      "field_report_transcripts_route",
      sql`(${t.routeStatus} IS NULL OR ${t.routeStatus} IN ('A_FAIRE', 'EN_COURS', 'FAITE', 'ECHEC')) AND ((${t.routeStatus} IS NULL) = (${t.status} <> 'FAITE'))`,
    ),
    check("field_report_transcripts_done", sql`(${t.transcribedAt} IS NOT NULL) = (${t.status} = 'FAITE')`),
    index("field_report_transcripts_work_idx").on(t.organizationId, t.status, t.routeStatus),
  ],
);

export const missionSuggestions = pgTable(
  "mission_suggestions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    missionId: uuid("mission_id").notNull(),
    reportId: uuid("report_id").notNull(),
    intent: text("intent").$type<"STATUT" | "PREUVE" | "RESSOURCE" | "OPPORTUNITE">().notNull(),
    summary: text("summary").notNull(),
    statusHint: text("status_hint").$type<"COMMENCEE" | "TERMINEE">(),
    incident: boolean("incident").notNull().default(false),
    catalogItemId: uuid("catalog_item_id"),
    state: text("state").$type<"PROPOSEE" | "FAITE" | "ECARTEE">().notNull().default("PROPOSEE"),
    decidedBy: uuid("decided_by"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("mission_suggestions_report_uq").on(t.reportId),
    foreignKey({ name: "mission_suggestions_mission_same_org_fk", columns: [t.organizationId, t.missionId], foreignColumns: [missions.organizationId, missions.id] }),
    foreignKey({ name: "mission_suggestions_transcript_same_org_fk", columns: [t.organizationId, t.reportId], foreignColumns: [fieldReportTranscripts.organizationId, fieldReportTranscripts.reportId] }),
    foreignKey({ name: "mission_suggestions_item_same_org_fk", columns: [t.organizationId, t.catalogItemId], foreignColumns: [catalogItems.organizationId, catalogItems.id] }),
    foreignKey({ name: "mission_suggestions_by_same_org_fk", columns: [t.organizationId, t.decidedBy], foreignColumns: [users.organizationId, users.id] }),
    check("mission_suggestions_intent", sql`${t.intent} IN ('STATUT', 'PREUVE', 'RESSOURCE', 'OPPORTUNITE')`),
    check("mission_suggestions_summary", sql`char_length(${t.summary}) BETWEEN 1 AND 200 AND ${t.summary} !~ '[[:cntrl:]]'`),
    check("mission_suggestions_hint", sql`${t.statusHint} IS NULL OR (${t.statusHint} IN ('COMMENCEE', 'TERMINEE') AND ${t.intent} = 'STATUT')`),
    check("mission_suggestions_incident", sql`NOT ${t.incident} OR ${t.intent} = 'RESSOURCE'`),
    check("mission_suggestions_item", sql`${t.catalogItemId} IS NULL OR ${t.intent} = 'RESSOURCE'`),
    check("mission_suggestions_state", sql`${t.state} IN ('PROPOSEE', 'FAITE', 'ECARTEE')`),
    check("mission_suggestions_decided", sql`(${t.state} = 'PROPOSEE') = (${t.decidedAt} IS NULL) AND (${t.decidedAt} IS NULL) = (${t.decidedBy} IS NULL)`),
    index("mission_suggestions_mission_idx").on(t.organizationId, t.missionId, t.state),
  ],
);
