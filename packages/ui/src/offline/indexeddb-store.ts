import { OfflineUnavailable, scopedFromRaw, type CurrentScope, type OfflineStore, type RawScope, type ScopeInfo, type StoreName } from "./store.js";

/*
 * T3.2 (ADR-039) — adaptateur IndexedDB (navigateur, Tauri, Capacitor). Une base `timbak-<userId>`
 * (magasins outbox, drafts, cache, meta) par personne ; une base d'index `timbak-scopes`.
 * Jamais de localStorage pour des données métier.
 */
const VERSION = 1;
const SCOPED_STORES: (StoreName | "meta")[] = ["outbox", "drafts", "cache", "meta"];
const INDEX_DB = "timbak-scopes";
const dbName = (userId: string) => `timbak-${userId}`;

const req = <T>(r: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });

function openDb(idb: IDBFactory, name: string, stores: string[]): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let r: IDBOpenDBRequest;
    try {
      r = idb.open(name, VERSION);
    } catch (e) {
      reject(new OfflineUnavailable(e));
      return;
    }
    r.onupgradeneeded = () => {
      for (const s of stores) if (!r.result.objectStoreNames.contains(s)) r.result.createObjectStore(s);
    };
    r.onsuccess = () => {
      const db = r.result;
      // Une autre fenêtre efface la base (déconnexion) : on lâche la nôtre pour ne pas la bloquer.
      db.onversionchange = () => db.close();
      resolve(db);
    };
    r.onerror = () => reject(new OfflineUnavailable(r.error));
    r.onblocked = () => reject(new OfflineUnavailable(new Error("bloqué")));
  });
}

function rawOf(db: IDBDatabase): RawScope {
  const tx = (s: string, mode: IDBTransactionMode) => db.transaction(s, mode).objectStore(s);
  const done = (t: IDBTransaction) =>
    new Promise<void>((resolve, reject) => {
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  const write = async (s: string, fn: (os: IDBObjectStore) => void) => {
    const t = db.transaction(s, "readwrite");
    fn(t.objectStore(s));
    await done(t);
  };
  return {
    getAll: <T>(s: StoreName) => req(tx(s, "readonly").getAll()) as Promise<T[]>,
    get: <T>(s: StoreName, k: string) => req(tx(s, "readonly").get(k)) as Promise<T | undefined>,
    put: (s, k, v) => write(s, (os) => os.put(v, k)),
    delete: (s, k) => write(s, (os) => os.delete(k)),
    clear: (s) => write(s, (os) => os.clear()),
  };
}

export function createIndexedDbOfflineStore(idb: IDBFactory | undefined = globalThis.indexedDB): OfflineStore {
  const open = new Map<string, Promise<IDBDatabase>>();
  const dbOf = (userId: string) => {
    if (!idb) return Promise.reject(new OfflineUnavailable());
    let p = open.get(userId);
    if (!p) {
      p = openDb(idb, dbName(userId), SCOPED_STORES);
      p.catch(() => open.delete(userId));
      open.set(userId, p);
    }
    return p;
  };
  let index: Promise<IDBDatabase> | null = null;
  const indexDb = () => {
    if (!idb) return Promise.reject(new OfflineUnavailable());
    if (!index) {
      index = openDb(idb, INDEX_DB, ["scopes", "meta"]);
      index.catch(() => (index = null));
    }
    return index;
  };
  let persistAsked = false;
  const askPersist = () => {
    if (persistAsked) return;
    persistAsked = true;
    // Évite l'effacement par le système sous pression ; refus sans conséquence.
    void globalThis.navigator?.storage?.persist?.().catch(() => undefined);
  };
  const deleteDb = async (userId: string) => {
    const p = open.get(userId);
    open.delete(userId);
    if (p) (await p.catch(() => null))?.close();
    if (!idb) return;
    await new Promise<void>((resolve, reject) => {
      const r = idb.deleteDatabase(dbName(userId));
      r.onsuccess = () => resolve();
      r.onerror = () => reject(r.error);
      // Une autre fenêtre la garde ouverte : elle sera effacée quand elle la lâchera.
      r.onblocked = () => resolve();
    });
  };
  const idx = async () => rawOfIndex(await indexDb());

  return {
    async openRaw(userId) {
      askPersist();
      return scopedFromRaw(rawOf(await dbOf(userId)));
    },
    async wipe(userId) {
      await deleteDb(userId);
      const i = await idx();
      await i.delete("scopes", userId);
      const cur = await i.get<CurrentScope>("meta", "current");
      if (cur?.userId === userId) await i.delete("meta", "current");
    },
    async wipeAll() {
      const i = await idx().catch(() => null);
      const all = i ? await i.getAll<ScopeInfo>("scopes") : [];
      for (const s of all) await deleteDb(s.userId);
      if (i) {
        await i.clear("scopes");
        await i.clear("meta");
      }
    },
    listScopes: async () => (await idx()).getAll<ScopeInfo>("scopes"),
    getScope: async (userId) => (await (await idx()).get<ScopeInfo>("scopes", userId)) ?? null,
    putScope: async (info) => (await idx()).put("scopes", info.userId, info),
    getCurrent: async () => (await (await idx()).get<CurrentScope>("meta", "current")) ?? null,
    setCurrent: async (c) => {
      const i = await idx();
      if (c) await i.put("meta", "current", c);
      else await i.delete("meta", "current");
    },
  };
}

type IndexStore = "scopes" | "meta";
function rawOfIndex(db: IDBDatabase) {
  const raw = rawOf(db) as unknown as {
    getAll<T>(s: IndexStore): Promise<T[]>;
    get<T>(s: IndexStore, k: string): Promise<T | undefined>;
    put<T>(s: IndexStore, k: string, v: T): Promise<void>;
    delete(s: IndexStore, k: string): Promise<void>;
    clear(s: IndexStore): Promise<void>;
  };
  return raw;
}
