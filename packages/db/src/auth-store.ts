import { sql } from "drizzle-orm";
import { withOrgContext, type Db, type Role } from "./org-context.js";
import { sessions } from "./schema/index.js";

/**
 * Accès pré-connexion : chaque fonction appelle la fonction PostgreSQL `auth_private.*` du même nom
 * (migrations/0002_auth_functions.sql). Les emails doivent déjà être normalisés.
 */

export async function signup(db: Db, i: { orgName: string; displayName: string; email: string }): Promise<{ created: boolean }> {
  const rows = await db.execute<{ created: boolean }>(
    sql`select auth_private.signup(${i.orgName}, ${i.displayName}, ${i.email}) as created`,
  );
  return { created: rows[0]?.created === true };
}

export async function requestLoginCode(
  db: Db,
  i: { email: string; codeHash: Buffer; expiresAt: Date; now: Date },
): Promise<{ issued: boolean }> {
  const rows = await db.execute<{ issued: boolean }>(
    sql`select auth_private.request_login_code(${i.email}, ${i.codeHash}, ${i.expiresAt.toISOString()}::timestamptz, ${i.now.toISOString()}::timestamptz) as issued`,
  );
  return { issued: rows[0]?.issued === true };
}

export interface Identity {
  userId: string;
  orgId: string;
}

export async function verifyLoginCode(db: Db, i: { email: string; codeHash: Buffer; now: Date }): Promise<Identity | null> {
  const rows = await db.execute<{ user_id: string; org_id: string }>(
    sql`select user_id, org_id from auth_private.verify_login_code(${i.email}, ${i.codeHash}, ${i.now.toISOString()}::timestamptz)`,
  );
  const r = rows[0];
  return r ? { userId: r.user_id, orgId: r.org_id } : null;
}

export async function redeemPairingCode(db: Db, i: { codeHash: Buffer; now: Date }): Promise<Identity | null> {
  const rows = await db.execute<{ user_id: string; org_id: string }>(
    sql`select user_id, org_id from auth_private.redeem_pairing_code(${i.codeHash}, ${i.now.toISOString()}::timestamptz)`,
  );
  const r = rows[0];
  return r ? { userId: r.user_id, orgId: r.org_id } : null;
}

/** Ouvre une session : acte du serveur après vérification du code, en contexte `SYSTEM` (le salarié n'a aucun droit d'ouvrir une session, ADR-038). */
export async function createSession(
  db: Db,
  i: { userId: string; orgId: string; tokenHash: Buffer; expiresAt: Date },
): Promise<void> {
  await withOrgContext(db, { orgId: i.orgId, userId: i.userId, role: "SYSTEM" }, (tx) =>
    tx.insert(sessions).values({ organizationId: i.orgId, userId: i.userId, tokenHash: i.tokenHash, expiresAt: i.expiresAt }),
  );
}

export interface ResolvedSession {
  sessionId: string;
  userId: string;
  orgId: string;
  role: Role;
  displayName: string;
}

export async function resolveSession(db: Db, i: { tokenHash: Buffer; now: Date; extendTo: Date }): Promise<ResolvedSession | null> {
  const rows = await db.execute<{ session_id: string; user_id: string; org_id: string; role: Role; display_name: string }>(
    sql`select session_id, user_id, org_id, role, display_name
        from auth_private.resolve_session(${i.tokenHash}, ${i.now.toISOString()}::timestamptz, ${i.extendTo.toISOString()}::timestamptz)`,
  );
  const r = rows[0];
  return r ? { sessionId: r.session_id, userId: r.user_id, orgId: r.org_id, role: r.role, displayName: r.display_name } : null;
}
