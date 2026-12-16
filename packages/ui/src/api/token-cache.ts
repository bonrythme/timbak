import { TOKEN_KEY, type TokenStorage } from "./client.js";

/** Stockage du téléphone (Capacitor Preferences sur Android et iPhone), asynchrone. */
export interface NativeTokenBackend {
  get(): Promise<string | null>;
  set(value: string): Promise<void>;
  remove(): Promise<void>;
}

/** Jeton servi en synchrone au client de l'API, écrit sur le téléphone en arrière-plan. */
export interface CachedTokenStorage extends TokenStorage {
  /** Attend la fin des écritures en cours (la déconnexion attend l'effacement sur le téléphone). */
  flush(): Promise<void>;
  /** Réessaie une écriture ou un effacement qui a échoué (au retour au premier plan). */
  retry(): Promise<void>;
}

/** Marque gardée dans l'ancien stockage tant que l'effacement sur le téléphone n'a pas réussi. */
export const ERASE_MARK_KEY = "timbak.session.a-effacer";

/**
 * Jeton de session gardé par le téléphone (T4.3 1c, ADR-049) : le stockage de la vue web peut être vidé par le système
 * (iPhone presque plein), pas celui de l'application. Lu une fois au lancement, puis servi depuis la mémoire (le client
 * de l'API reste synchrone). L'ancien stockage (`legacy`, celui des versions d'avant) sert de repli : il garde le jeton
 * tant que l'écriture sur le téléphone n'a pas réussi, et la marque « à effacer » tant que l'effacement n'a pas réussi.
 * Seule la clé `timbak.session` est concernée ; les autres passent par `legacy`. Aucune exception ne remonte.
 */
export async function createCachedTokenStorage(backend: NativeTokenBackend, legacy: TokenStorage): Promise<CachedTokenStorage> {
  let memory: string | null = null;
  /** Le jeton en mémoire n'est pas encore écrit sur le téléphone. */
  let dirty = false;
  let chain: Promise<void> = Promise.resolve();
  const queue = (job: () => Promise<void>): Promise<void> => (chain = chain.then(job, job).catch(() => undefined));

  const write = async (value: string) => {
    try {
      await backend.set(value);
      dirty = false;
      legacy.removeItem(TOKEN_KEY);
      legacy.removeItem(ERASE_MARK_KEY);
    } catch {
      dirty = true;
      legacy.setItem(TOKEN_KEY, value);
    }
  };
  const erase = async () => {
    try {
      await backend.remove();
      legacy.removeItem(ERASE_MARK_KEY);
    } catch {
      legacy.setItem(ERASE_MARK_KEY, "1");
    }
  };

  // Lancement : effacement en attente d'abord (personne n'est reconnecté avec un jeton qu'on a voulu effacer).
  if (legacy.getItem(ERASE_MARK_KEY)) {
    await erase();
    if (legacy.getItem(ERASE_MARK_KEY)) {
      legacy.removeItem(TOKEN_KEY);
      return storage();
    }
  }
  const old = legacy.getItem(TOKEN_KEY);
  let stored: string | null = null;
  let readable = true;
  try {
    stored = await backend.get();
  } catch {
    readable = false;
  }
  if (stored) {
    memory = stored;
    legacy.removeItem(TOKEN_KEY);
  } else if (old) {
    memory = old;
    if (readable) await write(old);
    else dirty = true;
  }
  return storage();

  function storage(): CachedTokenStorage {
    return {
      getItem: (key) => (key === TOKEN_KEY ? memory : legacy.getItem(key)),
      setItem: (key, value) => {
        if (key !== TOKEN_KEY) return legacy.setItem(key, value);
        memory = value;
        void queue(() => write(value));
      },
      removeItem: (key) => {
        if (key !== TOKEN_KEY) return legacy.removeItem(key);
        memory = null;
        dirty = false;
        legacy.removeItem(TOKEN_KEY);
        legacy.setItem(ERASE_MARK_KEY, "1");
        void queue(erase);
      },
      flush: () => queue(async () => undefined),
      retry: () =>
        queue(async () => {
          if (legacy.getItem(ERASE_MARK_KEY) && memory === null) await erase();
          else if (dirty && memory !== null) await write(memory);
        }),
    };
  }
}

/**
 * Relecture Fable P1 : l'application s'affiche toujours. Si le stockage natif ne répond pas à temps ou échoue, on
 * retombe sur `fallback()` (le stockage de la vue web) ; si celui-ci est lui-même illisible, sur une mémoire vive
 * (le salarié devra se reconnecter au prochain lancement, mais il n'a pas un écran noir).
 */
export async function storageWithin(native: Promise<TokenStorage>, fallback: () => TokenStorage, ms: number): Promise<TokenStorage> {
  const safeFallback = (): TokenStorage => {
    try {
      const s = fallback();
      s.getItem(TOKEN_KEY);
      return s;
    } catch {
      const m = new Map<string, string>();
      return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
    }
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  try {
    const won = await Promise.race([native, late]);
    return won ?? safeFallback();
  } catch {
    return safeFallback();
  } finally {
    clearTimeout(timer);
  }
}
