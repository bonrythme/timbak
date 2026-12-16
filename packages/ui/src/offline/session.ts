import type { Me } from "@timbak/shared";
import { useEffect, useState } from "react";
import { ApiError, type ApiClient } from "../api/client.js";
import { createMemoryOfflineStore } from "./memory-store.js";
import { lockScope, openScope, ScopeLocked, sweepLockedScopes, unlockScope } from "./scopes.js";
import type { OfflineStore, ScopedStore } from "./store.js";
import { createSyncEngine, type SyncEngine } from "./sync.js";
import { frTimeIn } from "../screens/quotes/quote-label.js";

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
  /** Retour du réseau : `/me` relu (heure du serveur, session encore valable ?), puis tout repart. */
  reconnect(): Promise<void>;
  close(): void;
}

/** Écart d'horloge appris en ligne, gardé pour un démarrage sans réseau (§ 6.3). */
const CLOCK_KEY = "clock-offset";

export async function startOfflineSession(o: {
  backing: OfflineStore;
  userId: string;
  organizationId: string | null;
  api: Pick<ApiClient, "sendReport" | "syncQuote" | "clockOffset">;
  onSession: () => void;
  /** Relit `/me` (heure du serveur, session valable). */
  refresh?: () => Promise<unknown>;
}): Promise<OfflineSession> {
  let volatile = false;
  let store: ScopedStore;
  try {
    store = await openScope(o.backing, o.userId, o.organizationId);
    // Rien ne reste « programmé » ou « en cours d'envoi » d'une session précédente (ajustement 1 de Nicolas).
    await store.outbox.recover();
  } catch (e) {
    // Verrou après 401 : jamais contourné. Toute autre panne (refus, quota, base abîmée) : on reste en ligne (revue I4).
    if (e instanceof ScopeLocked) throw e;
    volatile = true;
    store = await openScope(createMemoryOfflineStore(), o.userId, o.organizationId);
  }
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((f) => f());
  let savedOffset = (await store.cache.get<number>(CLOCK_KEY).catch(() => null))?.value ?? null;
  const clockOffset = () => {
    const live = o.api.clockOffset();
    if (live === null) return savedOffset;
    if (live !== savedOffset) {
      savedOffset = live;
      void store.cache.set(CLOCK_KEY, live, Date.now()).catch(() => undefined);
    }
    return live;
  };
  clockOffset();
  const engine = createSyncEngine({
    store,
    api: { sendReport: (m, r, signal) => o.api.sendReport(m, r, signal), syncQuote: (d, at, signal) => o.api.syncQuote(d, at, signal), clockOffset },
    onChange: notify,
    onSession: o.onSession,
  });
  let closed = false;
  async function reconnect() {
    try {
      await o.refresh?.();
      clockOffset();
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return o.onSession();
    }
    if (!closed) engine.resume();
  }
  const online = () => void reconnect();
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
    reconnect,
    close: () => {
      closed = true;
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

// ---------------------------------------------------------------- Démarrage, 401, déconnexion (§ 4.2)

export type BootApi = Pick<ApiClient, "hasSession" | "me" | "logout" | "sendReport" | "syncQuote" | "clockOffset">;

export type Boot =
  | { kind: "EN_LIGNE"; me: Me; session: OfflineSession }
  /** `/me` sans réponse : le couple mémorisé avec le jeton et ce qui était en cache. */
  | { kind: "HORS_LIGNE"; me: Me | null; fetchedAt: number | null; session: OfflineSession }
  | { kind: "CONNEXION"; reason: "SANS_SESSION" | "SESSION_EXPIREE" | "HORS_LIGNE_INCONNU" };

/** Personne connectée gardée en cache (son nom, son métier) pour un démarrage hors ligne. */
export const ME_KEY = "me";

/**
 * Démarrage (T3.2, § 4.2). `/me` réussi → base de cette personne (déverrouillée si c'est la même qu'avant le 401).
 * Pas de réseau → le couple mémorisé avec le jeton. 401 → cache effacé, file verrouillée, écran de connexion.
 */
export async function bootOffline(o: { backing: OfflineStore; api: BootApi; onSession: () => void; nowMs?: number }): Promise<Boot> {
  const now = o.nowMs ?? Date.now();
  await sweepLockedScopes(o.backing, now).catch(() => undefined);
  if (!o.api.hasSession()) {
    // Jeton retiré après un 401 vu par un écran : la personne mémorisée est verrouillée, son cache effacé (revue I6).
    const cur = await o.backing.getCurrent().catch(() => null);
    if (cur) await onUnauthorized(o.backing, null, cur.userId);
    return { kind: "CONNEXION", reason: "SANS_SESSION" };
  }
  let me: Me;
  try {
    me = await o.api.me();
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) {
      const cur = await o.backing.getCurrent().catch(() => null);
      if (cur) await onUnauthorized(o.backing, null, cur.userId);
      return { kind: "CONNEXION", reason: "SESSION_EXPIREE" };
    }
    const cur = await o.backing.getCurrent().catch(() => null);
    if (!cur) return { kind: "CONNEXION", reason: "HORS_LIGNE_INCONNU" };
    try {
      const session = await startOfflineSession({ backing: o.backing, userId: cur.userId, organizationId: cur.organizationId, api: o.api, onSession: o.onSession, refresh: () => o.api.me() });
      const cached = await session.store.cache.get<Me>(ME_KEY);
      return { kind: "HORS_LIGNE", me: cached?.value ?? null, fetchedAt: cached?.fetchedAt ?? null, session };
    } catch (err) {
      if (err instanceof ScopeLocked) return { kind: "CONNEXION", reason: "SESSION_EXPIREE" };
      throw err;
    }
  }
  return { kind: "EN_LIGNE", me, session: await openFor(o.backing, me, o.api, o.onSession, now) };
}

/** Après `/me` réussi : base de cette personne seulement, couple mémorisé à côté du jeton. */
export async function openFor(backing: OfflineStore, me: Me, api: BootApi, onSession: () => void, nowMs = Date.now()): Promise<OfflineSession> {
  const organizationId = me.role === "ADMIN" ? me.organization.id : null;
  // Un verrou ne se lève que pour la personne qu'il protège (même identifiant renvoyé par /me).
  if ((await backing.getScope(me.user.id).catch(() => null))?.lockedAt != null) await unlockScope(backing, me.user.id);
  await backing.setCurrent({ userId: me.user.id, organizationId }).catch(() => undefined);
  const session = await startOfflineSession({ backing, userId: me.user.id, organizationId, api, onSession, refresh: () => api.me() });
  await session.store.cache.set(ME_KEY, me, nowMs).catch(() => undefined);
  return session;
}

/** 401 : rien n'est plus montré ; la file et les brouillons attendent que la même personne se reconnecte. */
export async function onUnauthorized(backing: OfflineStore, session: OfflineSession | null, userId = session?.userId): Promise<void> {
  session?.close();
  if (!userId) return;
  await lockScope(backing, userId).catch(() => undefined);
  await backing.setCurrent(null).catch(() => undefined);
}

/**
 * « Me déconnecter » : le serveur est prévenu s'il répond ; sinon (pas de réseau) tout est effacé quand même :
 * base de la personne, jeton, couple mémorisé (ajustement 3 de Nicolas).
 */
export async function logoutEverywhere(o: { backing: OfflineStore; api: Pick<ApiClient, "logout">; session: OfflineSession | null }): Promise<void> {
  await o.api.logout().catch(() => undefined);
  o.session?.close();
  if (o.session) await o.backing.wipe(o.session.userId).catch(() => undefined);
  await o.backing.setCurrent(null).catch(() => undefined);
}

// ---------------------------------------------------------------- Cache de lecture

export const FIELD_MISSIONS_KEY = "field-missions";
export const fieldMissionKey = (id: string) => `field-mission:${id}`;

/**
 * Lecture « réseau d'abord » (§ 5, § 6.5) : la réponse du serveur est gardée ; sans réseau (statut 0), la dernière
 * réponse gardée est rendue avec son heure. Tout autre refus (404, 403…) passe tel quel.
 */
export async function readThrough<T>(session: OfflineSession | null, key: string, fetch: () => Promise<T>): Promise<{ value: T; fetchedAt: number | null; fromCache: boolean }> {
  try {
    const value = await fetch();
    await session?.store.cache.set(key, value, Date.now()).catch(() => undefined);
    return { value, fetchedAt: null, fromCache: false };
  } catch (e) {
    if (!(e instanceof ApiError && e.status === 0) || !session) throw e;
    const cached = await session.store.cache.get<T>(key).catch(() => null);
    if (!cached) throw e;
    return { value: cached.value, fetchedAt: cached.fetchedAt, fromCache: true };
  }
}

/** « Hors connexion — dernières infos du 14:05 », au fuseau de l'entreprise (T4.3 1c). */
export function offlineBanner(fetchedAt: number, timeZone: string): string {
  return `Hors connexion — dernières infos du ${frTimeIn(new Date(fetchedAt).toISOString(), timeZone)}`;
}

/** Réseau présent d'après l'appareil (événements online / offline). Un envoi qui échoue reste la vraie preuve. */
export function useOnline(): boolean {
  const [online, setOnline] = useState(() => (typeof navigator === "undefined" ? true : navigator.onLine !== false));
  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => {
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
    };
  }, []);
  return online;
}

/**
 * Écran affiché depuis le cache : au retour du réseau, il se relit tout seul et le bandeau « Hors connexion »
 * disparaît (retour de Nicolas du 15/12). Renvoie un compteur à mettre dans les dépendances de la lecture.
 */
export function useRefreshWhenOnline(showingCache: boolean): number {
  const online = useOnline();
  const [n, setN] = useState(0);
  useEffect(() => {
    if (online && showingCache) setN((x) => x + 1);
  }, [online]);
  return n;
}
