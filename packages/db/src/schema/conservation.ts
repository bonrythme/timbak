import { sql } from "drizzle-orm";
import { check, date, index, jsonb, pgTable, smallint, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { organizations } from "./organizations.js";

/*
 * Avis de conservation (T4.3 1b, ADR-048) : un lot d'éléments anciens (photos, vocaux, fichiers de dossier, documents
 * signés) qui seront effacés à `purge_on`, annoncé au dirigeant par la carte d'accueil et par email. Les éléments ne
 * gardent que leur sorte, leur identifiant, leur nombre et leur date : aucun libellé (titres relus à l'affichage).
 * RLS forcée : dirigeant en lecture, tâches de fond en écriture ; aucune suppression (migration 0032).
 */

export const CONSERVATION_EMAIL_STATUSES = ["A_ENVOYER", "ENVOYE", "ECHEC", "ABANDON"] as const;
export type ConservationEmailStatus = (typeof CONSERVATION_EMAIL_STATUSES)[number];

export interface StoredConservationItem {
  kind: "PHOTOS" | "VOCAUX" | "DOSSIER" | "DOCUMENT";
  id: string;
  count: number;
  dueOn: string;
}

export const conservationNotices = pgTable(
  "conservation_notices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    createdOn: date("created_on").notNull(),
    purgeOn: date("purge_on").notNull(),
    items: jsonb("items").$type<StoredConservationItem[]>().notNull(),
    emailStatus: text("email_status").$type<ConservationEmailStatus>().notNull().default("A_ENVOYER"),
    emailAttempts: smallint("email_attempts").notNull().default(0),
    emailedAt: timestamp("emailed_at", { withTimezone: true }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    doneAt: timestamp("done_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("conservation_notices_status", sql`${t.emailStatus} IN ('A_ENVOYER', 'ENVOYE', 'ECHEC', 'ABANDON')`),
    check("conservation_notices_emailed", sql`(${t.emailStatus} = 'ENVOYE') = (${t.emailedAt} IS NOT NULL)`),
    check("conservation_notices_attempts", sql`${t.emailAttempts} BETWEEN 0 AND 30`),
    check("conservation_notices_end", sql`NOT (${t.cancelledAt} IS NOT NULL AND ${t.doneAt} IS NOT NULL)`),
    check("conservation_notices_dates", sql`${t.purgeOn} >= ${t.createdOn} + 30`),
    check("conservation_notices_items", sql`jsonb_typeof(${t.items}) = 'array' AND jsonb_array_length(${t.items}) BETWEEN 1 AND 500 AND octet_length(${t.items}::text) <= 65536`),
    index("conservation_notices_open_idx").on(t.organizationId, t.purgeOn).where(sql`${t.cancelledAt} IS NULL AND ${t.doneAt} IS NULL`),
  ],
);
