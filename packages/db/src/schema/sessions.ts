import { foreignKey, pgTable, timestamp, uuid } from "drizzle-orm/pg-core";
import { bytea } from "./bytea.js";
import { organizations } from "./organizations.js";
import { users } from "./users.js";

/** Une connexion ouverte. Seule l'empreinte SHA-256 du jeton est gardée. */
export const sessions = pgTable("sessions", {
  id: uuid("id").primaryKey().defaultRandom(),
  organizationId: uuid("organization_id")
    .notNull()
    .references(() => organizations.id),
  userId: uuid("user_id").notNull(),
  tokenHash: bytea("token_hash").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
}, (t) => [
  foreignKey({ name: "sessions_user_same_org_fk", columns: [t.organizationId, t.userId], foreignColumns: [users.organizationId, users.id] }),
]);
