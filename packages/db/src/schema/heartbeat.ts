import { sql } from "drizzle-orm";
import { check, date, foreignKey, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { organizations } from "./organizations.js";
import { users } from "./users.js";

/*
 * Briefing et radar (T4.2, ADR-046). Le jour local où le briefing (07 h 30) et le radar (16 h 30) ont été posés pour
 * une entreprise — au plus une ligne par (entreprise, sorte, jour), tenue par la clé primaire — et les sujets
 * masqués « jusqu'à demain » par chaque dirigeant. RLS forcée : dirigeant et tâches de fond de l'entreprise ; le
 * salarié n'a aucune ligne (migration 0031).
 */

export const HEARTBEAT_KINDS = ["BRIEFING", "RADAR"] as const;

export const heartbeatDays = pgTable(
  "heartbeat_days",
  {
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    kind: text("kind").notNull(),
    localDate: date("local_date").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "heartbeat_days_pk", columns: [t.organizationId, t.kind, t.localDate] }),
    check("heartbeat_days_kind", sql`${t.kind} IN ('BRIEFING', 'RADAR')`),
  ],
);

export const homeHiddenSubjects = pgTable(
  "home_hidden_subjects",
  {
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    userId: uuid("user_id").notNull(),
    family: text("family").notNull(),
    subject: text("subject").notNull(),
    /** Jour local où le sujet revient (demain au moment du masquage) : masqué tant que ce jour n'est pas arrivé. */
    untilDate: date("until_date").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "home_hidden_subjects_pk", columns: [t.organizationId, t.userId, t.family, t.subject] }),
    foreignKey({ name: "home_hidden_subjects_user_same_org_fk", columns: [t.organizationId, t.userId], foreignColumns: [users.organizationId, users.id] }),
    check("home_hidden_subjects_family", sql`char_length(${t.family}) BETWEEN 1 AND 40`),
    check("home_hidden_subjects_subject", sql`char_length(${t.subject}) BETWEEN 1 AND 100`),
  ],
);
