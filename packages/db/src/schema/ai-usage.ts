import { sql } from "drizzle-orm";
import { check, index, integer, pgEnum, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { organizations } from "./organizations.js";

export const aiProvider = pgEnum("ai_provider", ["MISTRAL", "GLADIA"]);

/**
 * Consommation de l'assistant (T1.3, ADR-011, ADR-023) : ce qui a été consommé (jetons, secondes d'audio, pages),
 * jamais un montant ; la conversion en centimes est faite par `packages/shared` (arrondi au centime supérieur).
 * RLS forcée : lecture dirigeant et tâches de fond, écriture tâches de fond seulement ; ajout seulement.
 */
export const aiUsage = pgTable(
  "ai_usage",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    provider: aiProvider("provider").notNull(),
    model: text("model").notNull(),
    task: text("task").notNull(),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    audioSeconds: integer("audio_seconds").notNull().default(0),
    /** Pages lues (lecture de document, ADR-024). */
    pages: integer("pages").notNull().default(0),
    priceVersion: text("price_version").notNull(),
  },
  (t) => [
    check("ai_usage_counts", sql`${t.inputTokens} >= 0 AND ${t.outputTokens} >= 0 AND ${t.audioSeconds} >= 0`),
    check(
      "ai_usage_text_lengths",
      sql`char_length(${t.model}) BETWEEN 1 AND 80 AND char_length(${t.task}) BETWEEN 1 AND 40 AND char_length(${t.priceVersion}) BETWEEN 1 AND 20`,
    ),
    check("ai_usage_pages", sql`${t.pages} >= 0`),
    index("ai_usage_org_created_idx").on(t.organizationId, t.createdAt),
  ],
);
