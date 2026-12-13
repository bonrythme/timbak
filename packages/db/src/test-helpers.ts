import { sql } from "drizzle-orm";
import { createDb, type DbHandle } from "./client.js";
import { organizations, users } from "./schema/index.js";

/** Connexion propriétaire (migrations, préparation des données de test : contourne la RLS en dev). */
export function ownerDb(): DbHandle {
  return createDb(process.env["DATABASE_URL"] ?? "postgres://timbak:timbak@localhost:5432/timbak");
}

/** Connexion de l'API : rôle `timbak_app`, soumis à la RLS. */
export function appDb(): DbHandle {
  return createDb(process.env["APP_DATABASE_URL"] ?? "postgres://timbak_app:timbak_app@localhost:5432/timbak");
}

export interface SeededOrg {
  orgId: string;
  adminId: string;
  fieldId: string;
}

/** Crée une entreprise avec un dirigeant et un salarié, via la connexion propriétaire. */
export async function seedOrg(owner: DbHandle, label: string): Promise<SeededOrg> {
  const suffix = `${label}-${crypto.randomUUID().slice(0, 8)}`.toLowerCase();
  const [org] = await owner.db.insert(organizations).values({ name: `Entreprise ${label}` }).returning();
  if (!org) throw new Error("seedOrg : organisation non créée");
  const [admin] = await owner.db
    .insert(users)
    .values({ organizationId: org.id, email: `dirigeant-${suffix}@exemple.fr`, displayName: `Dirigeant ${label}`, role: "ADMIN" })
    .returning();
  const [field] = await owner.db
    .insert(users)
    .values({ organizationId: org.id, displayName: `Salarié ${label}`, role: "FIELD" })
    .returning();
  if (!admin || !field) throw new Error("seedOrg : utilisateurs non créés");
  return { orgId: org.id, adminId: admin.id, fieldId: field.id };
}

export async function countAs(owner: DbHandle, table: string, where: string): Promise<number> {
  const rows = await owner.db.execute<{ n: string }>(sql.raw(`select count(*)::text as n from ${table} where ${where}`));
  return Number(rows[0]?.n ?? 0);
}
