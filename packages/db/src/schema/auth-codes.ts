import { foreignKey, integer, pgTable, timestamp, uuid } from "drizzle-orm/pg-core";
import { bytea } from "./bytea.js";
import { organizations } from "./organizations.js";
import { users } from "./users.js";

/** Codes à 6 chiffres envoyés par email au dirigeant (empreinte HMAC uniquement). */
export const loginCodes = pgTable("login_codes", {
  id: uuid("id").primaryKey().defaultRandom(),
  organizationId: uuid("organization_id")
    .notNull()
    .references(() => organizations.id),
  userId: uuid("user_id").notNull(),
  codeHash: bytea("code_hash").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  attempts: integer("attempts").notNull().default(0),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  foreignKey({ name: "login_codes_user_same_org_fk", columns: [t.organizationId, t.userId], foreignColumns: [users.organizationId, users.id] }),
]);

/** Codes d'accès à usage unique donnés par le dirigeant à un salarié (empreinte HMAC uniquement). */
export const pairingCodes = pgTable("pairing_codes", {
  id: uuid("id").primaryKey().defaultRandom(),
  organizationId: uuid("organization_id")
    .notNull()
    .references(() => organizations.id),
  userId: uuid("user_id").notNull(),
  codeHash: bytea("code_hash").notNull().unique(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
  createdBy: uuid("created_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  foreignKey({ name: "pairing_codes_user_same_org_fk", columns: [t.organizationId, t.userId], foreignColumns: [users.organizationId, users.id] }),
  foreignKey({ name: "pairing_codes_creator_same_org_fk", columns: [t.organizationId, t.createdBy], foreignColumns: [users.organizationId, users.id] }),
]);
