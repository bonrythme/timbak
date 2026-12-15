import { MAX_LOCAL_DRAFTS, MAX_OUTBOX, type QuoteDraftInput } from "@timbak/shared";

/*
 * T3.2 (ADR-039) — stockage sur l'appareil. Interface asynchrone sans rien de propre à IndexedDB,
 * pour accueillir SQLite en T4.3. Une base par personne (identifiant de personne seul : `/me` ne donne
 * jamais l'identifiant d'entreprise au salarié), plus un index des personnes connues.
 */

export type OutboxState = "PROGRAMME" | "A_ENVOYER" | "ENVOI" | "ENVOYE" | "PAS_ENVOYE";
export interface OutboxItem {
  /** Identifiant créé par l'appareil : l'envoi est idempotent côté serveur. */
  id: string;
  missionId: string;
  kind: "PHOTO" | "VOCAL";
  /** Retiré dès l'envoi réussi (ajustement 1 de Nicolas). */
  blob: Blob | null;
  /** Heure brute de l'appareil ; corrigée de l'écart d'horloge à l'envoi. */
  capturedAtLocal: number;
  durationMs: number | null;
  state: OutboxState;
  attempts: number;
  nextTryAt: number;
  /** Code du refus définitif, ou du dernier échec. */
  problem: string | null;
  sentAt: number | null;
}

export type DraftState = "A_SYNCHRONISER" | "SYNCHRONISE" | "PAS_ENREGISTRE";
export interface LocalDraft {
  localDraftId: string;
  /** Devis du serveur une fois créé. */
  quoteId: string | null;
  input: QuoteDraftInput;
  /** Heure brute de la dernière frappe ; corrigée à l'envoi. */
  editedAtLocal: number;
  /** Version du serveur sur laquelle l'appareil travaille (garde de version). */
  baseEditedAt: string | null;
  /** Modifié depuis le dernier envoi réussi. */
  dirty: boolean;
  state: DraftState;
  problem: string | null;
  /** Copie faite parce qu'une version plus récente existait : identifiant du devis d'origine. */
  copyOf: string | null;
  attempts: number;
  nextTryAt: number;
}

export interface CacheEntry<T> {
  value: T;
  fetchedAt: number;
}

export interface ScopeInfo {
  userId: string;
  /** Connu pour le dirigeant seulement (contrôle). */
  organizationId: string | null;
  lastOpenedAt: number;
  /** Posé après un 401 : rien n'est montré tant que la même personne ne s'est pas reconnectée. */
  lockedAt: number | null;
}

export interface CurrentScope {
  userId: string;
  organizationId: string | null;
}

export interface ScopedStore {
  outbox: {
    put(item: OutboxItem): Promise<void>;
    list(): Promise<OutboxItem[]>;
    get(id: string): Promise<OutboxItem | null>;
    update(id: string, patch: Partial<OutboxItem>): Promise<OutboxItem | null>;
    remove(id: string): Promise<void>;
    count(): Promise<number>;
    /** Tout sauf les envoyés : c'est ce qui compte pour le plafond. */
    countUnsent(): Promise<number>;
    /** En attente de réseau : ni envoyés ni refusés. */
    countPending(): Promise<number>;
    markSent(id: string, nowMs: number): Promise<void>;
    /** Au démarrage et au départ de l'écran : rien ne reste « programmé » ou « en cours d'envoi ». */
    recover(): Promise<void>;
  };
  drafts: {
    put(d: LocalDraft): Promise<void>;
    list(): Promise<LocalDraft[]>;
    get(localDraftId: string): Promise<LocalDraft | null>;
    remove(localDraftId: string): Promise<void>;
    /**
     * Lire puis écrire d'un seul tenant (revue I2) : la saisie et la réponse du serveur ne s'écrasent jamais.
     * `fn` reçoit l'état actuel ; null efface. Sérialisé par brouillon dans cet onglet.
     */
    modify(localDraftId: string, fn: (cur: LocalDraft | null) => LocalDraft | null | Promise<LocalDraft | null>): Promise<LocalDraft | null>;
  };
  cache: {
    get<T>(key: string): Promise<CacheEntry<T> | null>;
    set<T>(key: string, value: T, fetchedAt: number): Promise<void>;
    clear(): Promise<void>;
  };
}

export interface OfflineStore {
  /** Ouverture brute ; passer par `openScope` (contrôle du verrou). */
  openRaw(userId: string): Promise<ScopedStore>;
  wipe(userId: string): Promise<void>;
  wipeAll(): Promise<void>;
  listScopes(): Promise<ScopeInfo[]>;
  getScope(userId: string): Promise<ScopeInfo | null>;
  putScope(info: ScopeInfo): Promise<void>;
  /** Couple mémorisé avec le jeton, pour un démarrage hors ligne. */
  getCurrent(): Promise<CurrentScope | null>;
  setCurrent(c: CurrentScope | null): Promise<void>;
}

/** Plafond atteint (100 envois ou 50 brouillons en attente). */
export class OfflineFull extends Error {
  constructor(readonly what: "OUTBOX" | "DRAFTS") {
    super("PLEIN");
  }
}

/** Le stockage de l'appareil ne s'ouvre pas (navigation privée, quota, refus) : l'application reste en ligne. */
export class OfflineUnavailable extends Error {
  constructor(cause?: unknown) {
    super("Hors-ligne indisponible sur cet appareil", { cause });
  }
}

// ---------------------------------------------------------------- Logique commune aux adaptateurs

export type StoreName = "outbox" | "drafts" | "cache";
/** Ce que chaque adaptateur fournit : des magasins clé → valeur, asynchrones. */
export interface RawScope {
  getAll<T>(store: StoreName): Promise<T[]>;
  get<T>(store: StoreName, key: string): Promise<T | undefined>;
  put<T>(store: StoreName, key: string, value: T): Promise<void>;
  delete(store: StoreName, key: string): Promise<void>;
  clear(store: StoreName): Promise<void>;
}

const byCapture = (a: OutboxItem, b: OutboxItem) => a.capturedAtLocal - b.capturedAtLocal || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const unsent = (i: OutboxItem) => i.state !== "ENVOYE";
const pending = (i: OutboxItem) => i.state === "PROGRAMME" || i.state === "A_ENVOYER" || i.state === "ENVOI";

export function scopedFromRaw(raw: RawScope): ScopedStore {
  const all = () => raw.getAll<OutboxItem>("outbox");
  // Une file par élément : chaque lecture-écriture attend la précédente sur le même élément.
  const queues = new Map<string, Promise<unknown>>();
  function serial<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = queues.get(key) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const settled = next.catch(() => undefined);
    queues.set(key, settled);
    void settled.then(() => {
      if (queues.get(key) === settled) queues.delete(key);
    });
    return next;
  }
  const outbox: ScopedStore["outbox"] = {
    async put(item) {
      const existing = await raw.get<OutboxItem>("outbox", item.id);
      if (!existing && unsent(item) && (await all()).filter(unsent).length >= MAX_OUTBOX) throw new OfflineFull("OUTBOX");
      await raw.put("outbox", item.id, item);
    },
    async list() {
      return (await all()).sort(byCapture);
    },
    async get(id) {
      return (await raw.get<OutboxItem>("outbox", id)) ?? null;
    },
    update: (id, patch) =>
      serial(`outbox/${id}`, async () => {
        const cur = await raw.get<OutboxItem>("outbox", id);
        if (!cur) return null;
        const next = { ...cur, ...patch, id };
        await raw.put("outbox", id, next);
        return next;
      }),
    remove: (id) => raw.delete("outbox", id),
    async count() {
      return (await all()).length;
    },
    async countUnsent() {
      return (await all()).filter(unsent).length;
    },
    async countPending() {
      return (await all()).filter(pending).length;
    },
    async markSent(id, nowMs) {
      await outbox.update(id, { state: "ENVOYE", sentAt: nowMs, blob: null, problem: null });
    },
    async recover() {
      for (const i of await all()) if (i.state === "PROGRAMME" || i.state === "ENVOI") await raw.put("outbox", i.id, { ...i, state: "A_ENVOYER" });
    },
  };
  async function putDraft(d: LocalDraft, existing: LocalDraft | null) {
    if (!existing && d.state !== "SYNCHRONISE") {
      const waiting = (await raw.getAll<LocalDraft>("drafts")).filter((x) => x.state !== "SYNCHRONISE").length;
      if (waiting >= MAX_LOCAL_DRAFTS) throw new OfflineFull("DRAFTS");
    }
    await raw.put("drafts", d.localDraftId, d);
  }
  const drafts: ScopedStore["drafts"] = {
    put: (d) => serial(`drafts/${d.localDraftId}`, async () => putDraft(d, (await raw.get<LocalDraft>("drafts", d.localDraftId)) ?? null)),
    list: () => raw.getAll<LocalDraft>("drafts"),
    async get(id) {
      return (await raw.get<LocalDraft>("drafts", id)) ?? null;
    },
    remove: (id) => serial(`drafts/${id}`, () => raw.delete("drafts", id)),
    modify: (id, fn) =>
      serial(`drafts/${id}`, async () => {
        const cur = (await raw.get<LocalDraft>("drafts", id)) ?? null;
        const next = await fn(cur);
        if (next === null) {
          if (cur) await raw.delete("drafts", id);
          return null;
        }
        await putDraft({ ...next, localDraftId: id }, cur);
        return next;
      }),
  };
  const cache: ScopedStore["cache"] = {
    async get<T>(key: string) {
      return (await raw.get<CacheEntry<T>>("cache", key)) ?? null;
    },
    set: (key, value, fetchedAt) => raw.put("cache", key, { value, fetchedAt }),
    clear: () => raw.clear("cache"),
  };
  return { outbox, drafts, cache };
}
