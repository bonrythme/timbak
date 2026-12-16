import { describe, expect, it } from "vitest";
import { TOKEN_KEY } from "./client.js";
import { ERASE_MARK_KEY, createCachedTokenStorage, storageWithin, type NativeTokenBackend } from "./token-cache.js";

/* T4.3 1c (ADR-049) : jeton de session gardé par le téléphone (Preferences), lu une fois, servi depuis la mémoire. */
function mem(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m };
}
function native(init: string | null = null) {
  const b = { value: init, failWrites: false, failReads: false, writes: 0 };
  const backend: NativeTokenBackend = {
    get: async () => {
      if (b.failReads) throw new Error("lecture impossible");
      return b.value;
    },
    set: async (v) => {
      b.writes += 1;
      if (b.failWrites) throw new Error("écriture impossible");
      b.value = v;
    },
    remove: async () => {
      if (b.failWrites) throw new Error("écriture impossible");
      b.value = null;
    },
  };
  return { b, backend };
}

describe("jeton de session gardé par le téléphone", () => {
  it("premier lancement après la mise à jour : le jeton de l'ancien stockage est recopié, puis retiré de l'ancien", async () => {
    const legacy = mem({ [TOKEN_KEY]: "jeton-1", "timbak.autre": "x" });
    const { b, backend } = native();
    const s = await createCachedTokenStorage(backend, legacy);
    expect(s.getItem(TOKEN_KEY)).toBe("jeton-1");
    expect(b.value).toBe("jeton-1");
    expect(legacy.m.has(TOKEN_KEY)).toBe(false);
    // Rien d'autre n'est recopié ni retiré.
    expect(legacy.m.get("timbak.autre")).toBe("x");
    expect(b.writes).toBe(1);
  });

  it("jeton déjà sur le téléphone : il l'emporte, l'ancien stockage est vidé", async () => {
    const legacy = mem({ [TOKEN_KEY]: "vieux" });
    const { backend } = native("natif");
    const s = await createCachedTokenStorage(backend, legacy);
    expect(s.getItem(TOKEN_KEY)).toBe("natif");
    expect(legacy.m.has(TOKEN_KEY)).toBe(false);
  });

  it("recopie qui échoue : le jeton reste dans l'ancien stockage et en mémoire, aucune déconnexion", async () => {
    const legacy = mem({ [TOKEN_KEY]: "jeton-1" });
    const { b, backend } = native();
    b.failWrites = true;
    const s = await createCachedTokenStorage(backend, legacy);
    expect(s.getItem(TOKEN_KEY)).toBe("jeton-1");
    expect(legacy.m.get(TOKEN_KEY)).toBe("jeton-1");
    // Au retour au premier plan, l'écriture est réessayée ; l'ancien stockage n'est vidé qu'après réussite.
    b.failWrites = false;
    await s.retry();
    expect(b.value).toBe("jeton-1");
    expect(legacy.m.has(TOKEN_KEY)).toBe(false);
  });

  it("lecture du téléphone impossible : l'ancien stockage sert de repli", async () => {
    const { b, backend } = native("natif");
    b.failReads = true;
    const s = await createCachedTokenStorage(backend, mem({ [TOKEN_KEY]: "jeton-1" }));
    expect(s.getItem(TOKEN_KEY)).toBe("jeton-1");
  });

  it("connexion : réponse immédiate depuis la mémoire, écriture sur le téléphone en arrière-plan", async () => {
    const legacy = mem();
    const { b, backend } = native();
    const s = await createCachedTokenStorage(backend, legacy);
    s.setItem(TOKEN_KEY, "neuf");
    expect(s.getItem(TOKEN_KEY)).toBe("neuf");
    await s.flush();
    expect(b.value).toBe("neuf");
    expect(legacy.m.has(TOKEN_KEY)).toBe(false);
  });

  it("écriture qui échoue : aucune exception, jeton gardé en mémoire et dans l'ancien stockage, réessayé", async () => {
    const legacy = mem();
    const { b, backend } = native();
    const s = await createCachedTokenStorage(backend, legacy);
    b.failWrites = true;
    expect(() => s.setItem(TOKEN_KEY, "neuf")).not.toThrow();
    await s.flush();
    expect(s.getItem(TOKEN_KEY)).toBe("neuf");
    expect(legacy.m.get(TOKEN_KEY)).toBe("neuf");
    b.failWrites = false;
    await s.retry();
    expect(b.value).toBe("neuf");
    expect(legacy.m.has(TOKEN_KEY)).toBe(false);
  });

  it("déconnexion ou 401 : effacé des deux côtés ; flush() attend l'effacement sur le téléphone", async () => {
    const legacy = mem();
    const { b, backend } = native("jeton-1");
    const s = await createCachedTokenStorage(backend, legacy);
    s.removeItem(TOKEN_KEY);
    expect(s.getItem(TOKEN_KEY)).toBeNull();
    await s.flush();
    expect(b.value).toBeNull();
    expect(legacy.m.has(TOKEN_KEY)).toBe(false);
    expect(legacy.m.has(ERASE_MARK_KEY)).toBe(false);
  });

  it("effacement qui échoue : la marque « à effacer » est rejouée au lancement suivant, le vieux jeton ne revient pas", async () => {
    const legacy = mem();
    const { b, backend } = native("jeton-1");
    const s = await createCachedTokenStorage(backend, legacy);
    b.failWrites = true;
    s.removeItem(TOKEN_KEY);
    await s.flush();
    expect(legacy.m.get(ERASE_MARK_KEY)).toBe("1");
    expect(b.value).toBe("jeton-1");
    // Lancement suivant : l'effacement passe, personne n'est reconnecté avec l'ancien jeton.
    b.failWrites = false;
    const next = await createCachedTokenStorage(backend, legacy);
    expect(next.getItem(TOKEN_KEY)).toBeNull();
    expect(b.value).toBeNull();
    expect(legacy.m.has(ERASE_MARK_KEY)).toBe(false);
  });

  it("effacement toujours impossible au lancement : personne n'est connecté pour autant", async () => {
    const legacy = mem({ [ERASE_MARK_KEY]: "1" });
    const { b, backend } = native("jeton-1");
    b.failWrites = true;
    const s = await createCachedTokenStorage(backend, legacy);
    expect(s.getItem(TOKEN_KEY)).toBeNull();
  });

  it("nouvelle connexion après une déconnexion : la marque d'effacement est retirée une fois le nouveau jeton écrit", async () => {
    const legacy = mem({ [ERASE_MARK_KEY]: "1" });
    const { b, backend } = native("jeton-1");
    b.failWrites = true;
    const s = await createCachedTokenStorage(backend, legacy);
    b.failWrites = false;
    s.setItem(TOKEN_KEY, "jeton-2");
    await s.flush();
    expect(b.value).toBe("jeton-2");
    expect(legacy.m.has(ERASE_MARK_KEY)).toBe(false);
    expect((await createCachedTokenStorage(backend, legacy)).getItem(TOKEN_KEY)).toBe("jeton-2");
  });

  it("les autres clés passent par l'ancien stockage, sans toucher au téléphone", async () => {
    const legacy = mem();
    const { b, backend } = native();
    const s = await createCachedTokenStorage(backend, legacy);
    s.setItem("timbak.autre", "y");
    expect(s.getItem("timbak.autre")).toBe("y");
    s.removeItem("timbak.autre");
    expect(legacy.m.has("timbak.autre")).toBe(false);
    expect(b.writes).toBe(0);
  });
});

describe("storageWithin : l'application s'affiche toujours (relecture Fable P1)", () => {
  it("rend le stockage natif quand il arrive à temps", async () => {
    const fast = mem();
    expect(await storageWithin(Promise.resolve(fast), () => mem(), 50)).toBe(fast);
  });
  it("retombe sur le repli si la lecture native échoue", async () => {
    const fallback = mem();
    expect(await storageWithin(Promise.reject(new Error("pont natif en panne")), () => fallback, 50)).toBe(fallback);
  });
  it("retombe sur le repli si la lecture native ne répond jamais", async () => {
    const fallback = mem();
    expect(await storageWithin(new Promise(() => undefined), () => fallback, 20)).toBe(fallback);
  });
  it("garde un stockage en mémoire si même le repli est illisible", async () => {
    const s = await storageWithin(Promise.reject(new Error("x")), () => {
      throw new Error("localStorage interdit");
    }, 20);
    s.setItem("k", "v");
    expect(s.getItem("k")).toBe("v");
  });
});
