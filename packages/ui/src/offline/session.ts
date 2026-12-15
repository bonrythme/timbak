import { useEffect, useState } from "react";
import type { ApiClient } from "../api/client.js";
import { createMemoryOfflineStore } from "./memory-store.js";
import { openScope } from "./scopes.js";
import { OfflineUnavailable, type OfflineStore, type ScopedStore } from "./store.js";
import { createSyncEngine, type SyncEngine } from "./sync.js";

/*
 * T3.2 (ADR-039) — la session hors-ligne d'une personne connectée : sa base, le moteur de synchronisation,
 * les déclencheurs (retour du réseau, retour au premier plan) et un abonnement pour rafraîchir les écrans.
 */
export interface OfflineSession {
  userId: string;
  store: ScopedStore;
  engine: SyncEngine;
  /** Stockage de l'appareil refusé : la file vit en mémoire seulement (« Hors-ligne indisponible sur cet appareil »). */
  volatile: boolean;
  subscribe(fn: () => void): () => void;
  notify(): void;
  close(): void;
}

export async function startOfflineSession(o: {
  backing: OfflineStore;
  userId: string;
  organizationId: string | null;
  api: Pick<ApiClient, "sendReport" | "syncQuote" | "clockOffset">;
  onSession: () => void;
}): Promise<OfflineSession> {
  let volatile = false;
  let store: ScopedStore;
  try {
    store = await openScope(o.backing, o.userId, o.organizationId);
  } catch (e) {
    if (!(e instanceof OfflineUnavailable)) throw e;
    volatile = true;
    store = await openScope(createMemoryOfflineStore(), o.userId, o.organizationId);
  }
  // Rien ne reste « programmé » ou « en cours d'envoi » d'une session précédente (ajustement 1 de Nicolas).
  await store.outbox.recover();
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((f) => f());
  const engine = createSyncEngine({
    store,
    api: { sendReport: (m, r) => o.api.sendReport(m, r), syncQuote: (d, at) => o.api.syncQuote(d, at), clockOffset: () => o.api.clockOffset() },
    onChange: notify,
    onSession: o.onSession,
  });
  const online = () => engine.kick();
  const visible = () => {
    if (document.visibilityState === "visible") engine.kick();
  };
  if (typeof window !== "undefined") window.addEventListener("online", online);
  if (typeof document !== "undefined") document.addEventListener("visibilitychange", visible);
  engine.kick();
  return {
    userId: o.userId,
    store,
    engine,
    volatile,
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    notify,
    close: () => {
      engine.stop();
      listeners.clear();
      if (typeof window !== "undefined") window.removeEventListener("online", online);
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", visible);
    },
  };
}

/** Rafraîchit l'écran à chaque changement de la file ou des brouillons. */
export function useOfflineTick(session: OfflineSession | null): number {
  const [tick, setTick] = useState(0);
  useEffect(() => (session ? session.subscribe(() => setTick((t) => t + 1)) : undefined), [session]);
  return tick;
}
