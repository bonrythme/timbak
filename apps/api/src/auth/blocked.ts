import { users, withOrgContext, type Db, type Role } from "@timbak/db";
import { normalizeEmail } from "@timbak/shared";
import { eq } from "drizzle-orm";

/**
 * Accès suspendus par `BLOCKED_EMAILS` (19/12, demande de Nicolas) : refus de la connexion et de toute requête
 * authentifiée, même avec une session encore valide. Retirer l'email de la liste rend l'accès, sans rien effacer.
 */
export const SUSPENDED = { error: "ACCES_SUSPENDU", message: "Accès suspendu" } as const;

export interface BlockList {
  readonly empty: boolean;
  readonly size: number;
  has(email: string | null | undefined): boolean;
}

export function createBlockList(emails: readonly string[] = []): BlockList {
  const set = new Set(emails.map((e) => normalizeEmail(e)).filter((e) => e.length > 0));
  return {
    empty: set.size === 0,
    size: set.size,
    has: (email) => !!email && set.has(normalizeEmail(email)),
  };
}

/** Email du compte de la session (null pour un salarié sans email), lu sous les règles d'isolation habituelles. */
export async function userEmail(db: Db, who: { orgId: string; userId: string; role: Role }): Promise<string | null> {
  const rows = await withOrgContext(
    db,
    { orgId: who.orgId, userId: who.userId, role: who.role },
    (tx) => tx.select({ email: users.email }).from(users).where(eq(users.id, who.userId)).limit(1),
    { readOnly: true },
  );
  return rows[0]?.email ?? null;
}

/** Vrai si le compte est suspendu. Aucune lecture en base quand la liste est vide (cas normal). */
export async function isSuspended(db: Db, list: BlockList, who: { orgId: string; userId: string; role: Role }): Promise<boolean> {
  if (list.empty) return false;
  return list.has(await userEmail(db, who));
}
