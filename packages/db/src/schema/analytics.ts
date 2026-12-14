import { sql } from "drizzle-orm";
import { check, date, foreignKey, index, jsonb, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { organizations } from "./organizations.js";
import { users } from "./users.js";

export const activityInsightOutcome = pgEnum("activity_insight_outcome", ["EN_COURS", "OK", "REJETE", "ECHEC"]);

/**
 * T2.6 étape 1 (ADR-036) — « Analyser mon mois » : une ligne `EN_COURS` par appel payé à l'assistant (l'essai), puis
 * une ligne de fin (`OK` avec les constats, `REJETE`, `ECHEC`) liée à l'essai. Ajout seulement, dirigeant seul.
 * L'empreinte est celle des chiffres envoyés : mêmes chiffres = réponse réaffichée sans nouvel appel.
 */
export const activityInsights = pgTable(
  "activity_insights",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    periodStart: date("period_start", { mode: "string" }).notNull(),
    periodEnd: date("period_end", { mode: "string" }).notNull(),
    figuresSha256: text("figures_sha256").notNull(),
    outcome: activityInsightOutcome("outcome").notNull(),
    attemptId: uuid("attempt_id"),
    insights: jsonb("insights"),
    model: text("model"),
    createdBy: uuid("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("activity_insights_org_id_uq").on(t.organizationId, t.id),
    uniqueIndex("activity_insights_attempt_uq").on(t.attemptId),
    foreignKey({ name: "activity_insights_attempt_same_org_fk", columns: [t.organizationId, t.attemptId], foreignColumns: [t.organizationId, t.id] }),
    foreignKey({ name: "activity_insights_user_same_org_fk", columns: [t.organizationId, t.createdBy], foreignColumns: [users.organizationId, users.id] }),
    index("activity_insights_lookup_idx").on(t.organizationId, t.periodStart, t.figuresSha256),
    check("activity_insights_period", sql`${t.periodEnd} >= ${t.periodStart}`),
    check("activity_insights_sha", sql`${t.figuresSha256} ~ '^[0-9a-f]{64}$'`),
    check(
      "activity_insights_outcome",
      sql`(${t.outcome} = 'EN_COURS') = (${t.attemptId} IS NULL) AND (${t.outcome} = 'OK') = (${t.insights} IS NOT NULL)`,
    ),
    check("activity_insights_model", sql`${t.model} IS NULL OR char_length(${t.model}) BETWEEN 1 AND 80`),
  ],
);
