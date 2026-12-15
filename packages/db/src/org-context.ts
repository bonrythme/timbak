import { sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";

export type Db = PostgresJsDatabase;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
export type Role = "ADMIN" | "FIELD";
/** Rôle déclaré à PostgreSQL : un utilisateur (`ADMIN`, `FIELD`) ou une tâche de fond (`SYSTEM`, jamais une personne — ADR-022). */
export type ContextRole = Role | "SYSTEM";

export interface OrgContext {
  orgId: string;
  userId?: string;
  /** Obligatoire depuis T3.1 (ADR-038) : sans rôle déclaré, la base ne laisse plus rien lire ni écrire. */
  role: ContextRole;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Exécute `fn` dans une transaction où l'entreprise courante est déclarée à PostgreSQL.
 * Les politiques RLS ne laissent voir et écrire que les lignes de cette entreprise.
 * La déclaration est locale à la transaction : elle disparaît à la fin, même en cas d'erreur.
 * `readOnly` : instantané en lecture seule (`REPEATABLE READ READ ONLY`, export comptable, ADR-043) — rien ne s'écrit et une
 * pièce émise pendant la lecture n'apparaît pas à moitié.
 */
export async function withOrgContext<T>(db: Db, ctx: OrgContext, fn: (tx: Tx) => Promise<T>, opts: { readOnly?: boolean } = {}): Promise<T> {
  if (!UUID.test(ctx.orgId)) throw new Error("withOrgContext : identifiant d'entreprise invalide");
  if (ctx.userId !== undefined && !UUID.test(ctx.userId)) {
    throw new Error("withOrgContext : identifiant d'utilisateur invalide");
  }
  return db.transaction(async (tx) => {
    await tx.execute(sql`select
      set_config('app.org_id', ${ctx.orgId}, true),
      set_config('app.user_id', ${ctx.userId ?? ""}, true),
      set_config('app.role', ${ctx.role}, true)`);
    return fn(tx);
  }, opts.readOnly ? { isolationLevel: "repeatable read", accessMode: "read only" } : undefined);
}
