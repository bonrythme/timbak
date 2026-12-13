import { createSession, type Db, type Identity } from "@timbak/db";
import type { SessionResponse } from "@timbak/shared";
import { DAY_MS, SESSION_DAYS } from "../auth/plugin.js";
import { generateSessionToken, sha256Token } from "../auth/crypto.js";

/** Ouvre une session de 90 jours et renvoie le jeton (seule fois où il existe en clair). */
export async function openSession(db: Db, who: Identity, now: Date): Promise<SessionResponse> {
  const token = generateSessionToken();
  const expiresAt = new Date(now.getTime() + SESSION_DAYS * DAY_MS);
  await createSession(db, { userId: who.userId, orgId: who.orgId, tokenHash: sha256Token(token), expiresAt });
  return { token, expiresAt: expiresAt.toISOString() };
}
