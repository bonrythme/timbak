import { sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";

export type Db = PostgresJsDatabase;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
export type Role = "ADMIN" | "FIELD";

export interface OrgContext {
  orgId: string;
  userId?: string;
  role?: Role;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Exécute `fn` dans une transaction où l'entreprise courante est déclarée à PostgreSQL.
 * Les politiques RLS ne laissent voir et écrire que les lignes de cette entreprise.
 * La déclaration est locale à la transaction : elle disparaît à la fin, même en cas d'erreur.
 */
export async function withOrgContext<T>(db: Db, ctx: OrgContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  if (!UUID.test(ctx.orgId)) throw new Error("withOrgContext : identifiant d'entreprise invalide");
  if (ctx.userId !== undefined && !UUID.test(ctx.userId)) {
    throw new Error("withOrgContext : identifiant d'utilisateur invalide");
  }
  return db.transaction(async (tx) => {
    await tx.execute(sql`select
      set_config('app.org_id', ${ctx.orgId}, true),
      set_config('app.user_id', ${ctx.userId ?? ""}, true),
      set_config('app.role', ${ctx.role ?? ""}, true)`);
    return fn(tx);
  });
}
