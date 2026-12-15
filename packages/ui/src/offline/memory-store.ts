import { scopedFromRaw, type CurrentScope, type OfflineStore, type RawScope, type ScopeInfo, type StoreName } from "./store.js";

/** T3.2 — adaptateur en mémoire (tests unitaires) ; même contrat que IndexedDB. */
export function createMemoryOfflineStore(): OfflineStore {
  const bases = new Map<string, Map<StoreName, Map<string, unknown>>>();
  const scopes = new Map<string, ScopeInfo>();
  let current: CurrentScope | null = null;

  const rawOf = (userId: string): RawScope => {
    const base = () => {
      let b = bases.get(userId);
      if (!b) {
        b = new Map([
          ["outbox", new Map()],
          ["drafts", new Map()],
          ["cache", new Map()],
        ]);
        bases.set(userId, b);
      }
      return b;
    };
    const m = (s: StoreName) => base().get(s)!;
    return {
      getAll: async <T>(s: StoreName) => [...m(s).values()].map((v) => ({ ...(v as object) }) as T),
      get: async <T>(s: StoreName, k: string) => {
        const v = m(s).get(k);
        return v === undefined ? undefined : ({ ...(v as object) } as T);
      },
      put: async (s, k, v) => {
        m(s).set(k, { ...(v as object) });
      },
      delete: async (s, k) => {
        m(s).delete(k);
      },
      clear: async (s) => {
        m(s).clear();
      },
    };
  };

  return {
    openRaw: async (userId) => scopedFromRaw(rawOf(userId)),
    wipe: async (userId) => {
      bases.delete(userId);
      scopes.delete(userId);
      if (current?.userId === userId) current = null;
    },
    wipeAll: async () => {
      bases.clear();
      scopes.clear();
      current = null;
    },
    listScopes: async () => [...scopes.values()].map((s) => ({ ...s })),
    getScope: async (userId) => (scopes.has(userId) ? { ...scopes.get(userId)! } : null),
    putScope: async (info) => {
      scopes.set(info.userId, { ...info });
    },
    getCurrent: async () => (current ? { ...current } : null),
    setCurrent: async (c) => {
      current = c ? { ...c } : null;
    },
  };
}
