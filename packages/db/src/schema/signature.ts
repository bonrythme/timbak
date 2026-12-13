import { sql } from "drizzle-orm";
import { check, customType, foreignKey, index, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { organizations } from "./organizations.js";
import { users } from "./users.js";

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });

export const signatureSource = pgEnum("signature_source", ["DRAWN", "PHOTO"]);

/**
 * Signature du dirigeant (T1.1 étape 2, ADR-016, ADR-021). Lisible et inscriptible seulement par un `ADMIN`
 * de la même entreprise (politique RLS à double condition, migration 0005). Aucune suppression : remplacer
 * = remplir `replaced_at` sur l'ancienne puis ajouter la nouvelle. Une seule signature active par entreprise.
 */
export const leaderSignatures = pgTable(
  "leader_signatures",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    userId: uuid("user_id").notNull(),
    imagePng: bytea("image_png").notNull(),
    source: signatureSource("source").notNull(),
    sha256: text("sha256").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    replacedAt: timestamp("replaced_at", { withTimezone: true }),
  },
  (t) => [
    foreignKey({ name: "leader_signatures_user_same_org_fk", columns: [t.organizationId, t.userId], foreignColumns: [users.organizationId, users.id] }),
    check("leader_signatures_size", sql`octet_length(${t.imagePng}) BETWEEN 8 AND 204800`),
    check("leader_signatures_sha256", sql`${t.sha256} ~ '^[0-9a-f]{64}$'`),
    uniqueIndex("leader_signatures_one_active").on(t.organizationId).where(sql`${t.replacedAt} IS NULL`),
    index("leader_signatures_org_created_idx").on(t.organizationId, t.createdAt),
  ],
);
