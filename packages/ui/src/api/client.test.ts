import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, createApiClient } from "./client.js";

/* T3.2 (revue I5, I6, I7) — délai d'attente, 401 périmé, 401 vu par n'importe quel écran. */
function memStorage(token: string | null) {
  const m = new Map<string, string>();
  if (token) m.set("timbak.session", token);
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m };
}
afterEach(() => vi.unstubAllGlobals());

describe("client de l'API", () => {
  it("une requête qui ne répond jamais finit en « réseau » (statut 0) après le délai", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", (_u: string, init: RequestInit) => new Promise((_r, reject) => init.signal?.addEventListener("abort", () => reject(new DOMException("abort", "AbortError")))));
    const api = createApiClient("http://x", memStorage("t1"));
    const p = api.me().catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(21_000);
    const e = await p;
    vi.useRealTimers();
    expect(e).toBeInstanceOf(ApiError);
    expect((e as ApiError).status).toBe(0);
  });

  it("401 sur une requête faite avec l'ancien jeton : le jeton de la personne connectée depuis reste", async () => {
    const storage = memStorage("ancien");
    let release!: () => void;
    vi.stubGlobal("fetch", () => new Promise<Response>((r) => (release = () => r(new Response(JSON.stringify({ error: "NON_CONNECTE" }), { status: 401 })))));
    const api = createApiClient("http://x", storage);
    const seen = vi.fn();
    api.onUnauthorized(seen);
    const p = api.me().catch((e: unknown) => e);
    storage.setItem("timbak.session", "nouveau");
    release();
    expect(((await p) as ApiError).status).toBe(401);
    expect(storage.getItem("timbak.session")).toBe("nouveau");
    expect(seen).not.toHaveBeenCalled();
  });

  it("401 avec le jeton courant : jeton oublié et l'application prévenue, quel que soit l'écran", async () => {
    const storage = memStorage("t1");
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ error: "NON_CONNECTE" }), { status: 401 }));
    const api = createApiClient("http://x", storage);
    const seen = vi.fn();
    api.onUnauthorized(seen);
    await api.clients().catch(() => undefined);
    expect(storage.getItem("timbak.session")).toBeNull();
    expect(seen).toHaveBeenCalledTimes(1);
  });
});
