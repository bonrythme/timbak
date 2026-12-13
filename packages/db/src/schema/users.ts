import { sql } from "drizzle-orm";
import { check, pgEnum, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { organizations } from "./organizations.js";

export const userRole = pgEnum("user_role", ["ADMIN", "FIELD"]);
export const userStatus = pgEnum("user_status", ["ACTIVE", "DISABLED"]);

/** Une personne. En V1, une personne appartient à une seule entreprise (ADR-019). */
export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    /** Toujours normalisé (minuscules, sans espaces). Absent pour un salarié. */
    email: text("email").unique(),
    displayName: text("display_name").notNull(),
    role: userRole("role").notNull(),
    status: userStatus("status").notNull().default("ACTIVE"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    disabledAt: timestamp("disabled_at", { withTimezone: true }),
  },
  (t) => [
    check("users_admin_has_email", sql`${t.role} <> 'ADMIN' OR ${t.email} IS NOT NULL`),
    check("users_email_normalized", sql`${t.email} = lower(btrim(${t.email}))`),
    // Cible des clés étrangères composées : une ligne d'une entreprise ne peut viser qu'un utilisateur de la même entreprise.
    unique("users_org_id_unique").on(t.organizationId, t.id),
  ],
);
