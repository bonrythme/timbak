import { pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

/** Une entreprise cliente de Timbak. Cloisonnée par RLS sur `id`. */
export const organizations = pgTable("organizations", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
