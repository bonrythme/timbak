import { LOCK_DAYS } from "@timbak/shared";
import type { OfflineStore, ScopedStore } from "./store.js";

/** Couple verrouillé après un 401 : rien n'est montré tant que la même personne ne s'est pas reconnectée. */
export class ScopeLocked extends Error {
  constructor() {
    super("VERROUILLE");
  }
}

/**
 * Ouvre la base d'une personne (T3.2, § 4.2). Refusé si elle est verrouillée. L'entreprise, connue
 * pour le dirigeant, est notée à titre de contrôle : une autre entreprise pour la même personne = base effacée.
 */
export async function openScope(store: OfflineStore, userId: string, organizationId: string | null, nowMs = Date.now()): Promise<ScopedStore> {
  const info = await store.getScope(userId);
  if (info?.lockedAt != null) throw new ScopeLocked();
  if (info && info.organizationId && organizationId && info.organizationId !== organizationId) await store.wipe(userId);
  await store.putScope({ userId, organizationId: organizationId ?? info?.organizationId ?? null, lastOpenedAt: nowMs, lockedAt: null });
  return store.openRaw(userId);
}

/** Après un 401 : verrouille la file et les brouillons, efface le cache de lecture tout de suite. */
export async function lockScope(store: OfflineStore, userId: string, nowMs = Date.now()): Promise<void> {
  const info = await store.getScope(userId);
  await (await store.openRaw(userId)).cache.clear();
  await store.putScope({ userId, organizationId: info?.organizationId ?? null, lastOpenedAt: info?.lastOpenedAt ?? nowMs, lockedAt: nowMs });
}

/** La même personne s'est reconnectée (`/me` a renvoyé son identifiant). */
export async function unlockScope(store: OfflineStore, userId: string): Promise<void> {
  const info = await store.getScope(userId);
  if (info) await store.putScope({ ...info, lockedAt: null });
}

/** Au démarrage : un couple verrouillé depuis plus de 7 jours est effacé. */
export async function sweepLockedScopes(store: OfflineStore, nowMs = Date.now()): Promise<void> {
  const limit = LOCK_DAYS * 86_400_000;
  for (const s of await store.listScopes()) if (s.lockedAt != null && nowMs - s.lockedAt > limit) await store.wipe(s.userId);
}
