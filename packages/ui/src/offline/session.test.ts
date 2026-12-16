import type { Me } from "@timbak/shared";
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client.js";
import { createMemoryOfflineStore } from "./memory-store.js";
import { bootOffline, logoutEverywhere, onUnauthorized, type BootApi } from "./session.js";
import type { OutboxItem } from "./store.js";

/* T3.2 (ADR-039) — démarrage, 401, changement de personne, déconnexion (même hors ligne). */
const admin = (id: string): Me => ({ role: "ADMIN", user: { id, displayName: "Paul", email: "p@exemple.fr" }, organization: { id: "org-1", name: "Menuiserie", tradePack: null, timeZone: "Europe/Paris" }, serverTime: "2026-12-15T10:00:00.000Z" });
const worker = (id: string): Me => ({ role: "FIELD", user: { id, displayName: "Léa" }, organization: { name: "Menuiserie", tradePack: "CHANTIER", timeZone: "Europe/Paris" }, serverTime: "2026-12-15T10:00:00.000Z" });
const item = (id: string): OutboxItem => ({ id, missionId: "m1", kind: "PHOTO", blob: new Blob([new Uint8Array([1])]), capturedAtLocal: 1, durationMs: null, state: "A_ENVOYER", attempts: 0, nextTryAt: Number.MAX_SAFE_INTEGER, problem: null, sentAt: null });

function fakeApi(me: () => Promise<Me>, token = true): BootApi & { token: boolean } {
  const api = {
    token,
    hasSession: () => api.token,
    me,
    logout: vi.fn(async () => {
      api.token = false;
    }),
    sendReport: vi.fn(),
    syncQuote: vi.fn(),
    clockOffset: () => null,
  };
  return api as unknown as BootApi & { token: boolean };
}

describe("démarrage", () => {
  it("/me réussi → base de la personne ouverte, couple mémorisé, en ligne", async () => {
    const backing = createMemoryOfflineStore();
    const boot = await bootOffline({ backing, api: fakeApi(async () => worker("u1")), onSession: () => undefined });
    expect(boot.kind).toBe("EN_LIGNE");
    expect(await backing.getCurrent()).toEqual({ userId: "u1", organizationId: null });
    if (boot.kind === "EN_LIGNE") boot.session.close();
  });

  it("pas de réseau → couple mémorisé, cache, hors ligne", async () => {
    const backing = createMemoryOfflineStore();
    const first = await bootOffline({ backing, api: fakeApi(async () => worker("u1")), onSession: () => undefined });
    if (first.kind !== "EN_LIGNE") throw new Error("attendu en ligne");
    await first.session.store.outbox.put(item("x"));
    first.session.close();
    const boot = await bootOffline({ backing, api: fakeApi(async () => Promise.reject(new ApiError(0, "RESEAU"))), onSession: () => undefined });
    expect(boot.kind).toBe("HORS_LIGNE");
    if (boot.kind !== "HORS_LIGNE") return;
    expect(boot.me?.user.id).toBe("u1");
    expect(await boot.session.store.outbox.count()).toBe(1);
    boot.session.close();
  });

  it("401 → cache effacé, file verrouillée, connexion ; autre personne : base distincte ; même personne : reprise", async () => {
    const backing = createMemoryOfflineStore();
    const first = await bootOffline({ backing, api: fakeApi(async () => worker("u1")), onSession: () => undefined });
    if (first.kind !== "EN_LIGNE") throw new Error("attendu en ligne");
    await first.session.store.outbox.put(item("x"));
    await first.session.store.cache.set("missions", [1], 5);
    first.session.close();

    const refused = await bootOffline({ backing, api: fakeApi(async () => Promise.reject(new ApiError(401, "NON_CONNECTE"))), onSession: () => undefined });
    expect(refused.kind).toBe("CONNEXION");
    expect(await backing.getCurrent()).toBeNull();
    expect((await backing.getScope("u1"))?.lockedAt).not.toBeNull();
    expect(await (await backing.openRaw("u1")).cache.get("missions")).toBeNull();

    const other = await bootOffline({ backing, api: fakeApi(async () => worker("u2")), onSession: () => undefined });
    if (other.kind !== "EN_LIGNE") throw new Error("attendu en ligne");
    expect(await other.session.store.outbox.count()).toBe(0);
    other.session.close();
    expect((await backing.getScope("u1"))?.lockedAt).not.toBeNull();

    const same = await bootOffline({ backing, api: fakeApi(async () => worker("u1")), onSession: () => undefined });
    if (same.kind !== "EN_LIGNE") throw new Error("attendu en ligne");
    expect(await same.session.store.outbox.count()).toBe(1);
    same.session.close();
  });

  it("sans jeton → connexion, sans appel", async () => {
    const me = vi.fn(async () => worker("u1"));
    expect((await bootOffline({ backing: createMemoryOfflineStore(), api: fakeApi(me, false), onSession: () => undefined })).kind).toBe("CONNEXION");
    expect(me).not.toHaveBeenCalled();
  });

  it("401 pendant la session : verrouillé, cache effacé, couple oublié", async () => {
    const backing = createMemoryOfflineStore();
    const boot = await bootOffline({ backing, api: fakeApi(async () => admin("a1")), onSession: () => undefined });
    if (boot.kind !== "EN_LIGNE") throw new Error("attendu en ligne");
    await boot.session.store.cache.set("clients", [1], 5);
    await onUnauthorized(backing, boot.session);
    expect((await backing.getScope("a1"))?.lockedAt).not.toBeNull();
    expect(await backing.getCurrent()).toBeNull();
    expect(await (await backing.openRaw("a1")).cache.get("clients")).toBeNull();
  });
});

describe("déconnexion", () => {
  it("en ligne → base effacée, jeton et couple oubliés", async () => {
    const backing = createMemoryOfflineStore();
    const api = fakeApi(async () => worker("u1"));
    const boot = await bootOffline({ backing, api, onSession: () => undefined });
    if (boot.kind !== "EN_LIGNE") throw new Error("attendu en ligne");
    await boot.session.store.outbox.put(item("x"));
    await logoutEverywhere({ backing, api, session: boot.session });
    expect(api.logout).toHaveBeenCalledTimes(1);
    expect(await backing.listScopes()).toEqual([]);
    expect(await backing.getCurrent()).toBeNull();
    expect(await (await backing.openRaw("u1")).outbox.count()).toBe(0);
  });

  it("hors ligne (logout en échec réseau) → effacé quand même (ajustement 3 de Nicolas)", async () => {
    const backing = createMemoryOfflineStore();
    const api = fakeApi(async () => worker("u1"));
    const boot = await bootOffline({ backing, api, onSession: () => undefined });
    if (boot.kind !== "EN_LIGNE") throw new Error("attendu en ligne");
    await boot.session.store.outbox.put(item("x"));
    api.logout = vi.fn(async () => {
      api.token = false;
      throw new ApiError(0, "RESEAU");
    });
    await logoutEverywhere({ backing, api, session: boot.session });
    expect(api.token).toBe(false);
    expect(await backing.listScopes()).toEqual([]);
    expect(await backing.getCurrent()).toBeNull();
    expect(await (await backing.openRaw("u1")).outbox.count()).toBe(0);
  });
});

describe("cache de lecture", () => {
  it("réseau d'abord, cache sans réseau, autres refus inchangés ; bandeau à l'heure", async () => {
    const { readThrough, offlineBanner } = await import("./session.js");
    const backing = createMemoryOfflineStore();
    const boot = await bootOffline({ backing, api: fakeApi(async () => worker("u1")), onSession: () => undefined });
    if (boot.kind !== "EN_LIGNE") throw new Error("attendu en ligne");
    expect(await readThrough(boot.session, "k", async () => [1])).toMatchObject({ value: [1], fromCache: false });
    expect(await readThrough(boot.session, "k", async () => Promise.reject(new ApiError(0, "RESEAU")))).toMatchObject({ value: [1], fromCache: true });
    await expect(readThrough(boot.session, "k", async () => Promise.reject(new ApiError(404, "INTROUVABLE")))).rejects.toMatchObject({ status: 404 });
    await expect(readThrough(boot.session, "autre", async () => Promise.reject(new ApiError(0, "RESEAU")))).rejects.toMatchObject({ status: 0 });
    expect(offlineBanner(Date.parse("2026-12-15T13:05:00Z"), "Europe/Paris")).toBe("Hors connexion — dernières infos du 14:05");
    expect(offlineBanner(Date.parse("2026-12-15T13:05:00Z"), "Indian/Reunion")).toBe("Hors connexion — dernières infos du 17:05");
    boot.session.close();
  });
});

describe("heure du téléphone fausse et démarrage sans réseau (revue I3)", () => {
  it("l'écart d'horloge appris en ligne est gardé sur l'appareil et sert après un démarrage hors ligne", async () => {
    const backing = createMemoryOfflineStore();
    const online = fakeApi(async () => worker("u1"));
    (online as unknown as { clockOffset: () => number | null }).clockOffset = () => -3_600_000;
    const first = await bootOffline({ backing, api: online, onSession: () => undefined });
    if (first.kind !== "EN_LIGNE") throw new Error("attendu en ligne");
    first.session.close();
    const sendReport = vi.fn(async () => ({}));
    const offline = fakeApi(async () => Promise.reject(new ApiError(0, "RESEAU")));
    (offline as unknown as { sendReport: unknown }).sendReport = sendReport;
    const boot = await bootOffline({ backing, api: offline, onSession: () => undefined });
    if (boot.kind !== "HORS_LIGNE") throw new Error("attendu hors ligne");
    await boot.session.store.outbox.put({ ...item("x"), capturedAtLocal: Date.parse("2026-12-15T10:00:00Z"), nextTryAt: 0 });
    await boot.session.engine.run();
    expect(sendReport).toHaveBeenCalledWith("m1", expect.objectContaining({ capturedAt: "2026-12-15T09:00:00.000Z" }), expect.anything());
    boot.session.close();
  });

  it("retour du réseau : /me relu avant d'envoyer ; 401 à ce moment → session close", async () => {
    const backing = createMemoryOfflineStore();
    const first = await bootOffline({ backing, api: fakeApi(async () => worker("u1")), onSession: () => undefined });
    if (first.kind !== "EN_LIGNE") throw new Error("attendu en ligne");
    first.session.close();
    let answer: () => Promise<Me> = async () => Promise.reject(new ApiError(0, "RESEAU"));
    const api = fakeApi(() => answer());
    const onSession = vi.fn();
    const boot = await bootOffline({ backing, api, onSession });
    if (boot.kind !== "HORS_LIGNE") throw new Error("attendu hors ligne");
    answer = async () => Promise.reject(new ApiError(401, "NON_CONNECTE"));
    await boot.session.reconnect();
    expect(onSession).toHaveBeenCalled();
    boot.session.close();
  });
});

describe("401 vu ailleurs que par le moteur (revue I6)", () => {
  it("plus de jeton mais une personne mémorisée → sa base est verrouillée et son cache effacé au démarrage", async () => {
    const backing = createMemoryOfflineStore();
    const first = await bootOffline({ backing, api: fakeApi(async () => admin("u1")), onSession: () => undefined });
    if (first.kind !== "EN_LIGNE") throw new Error("attendu en ligne");
    await first.session.store.cache.set("clients", [1], 5);
    first.session.close();
    const boot = await bootOffline({ backing, api: fakeApi(async () => admin("u1"), false), onSession: () => undefined });
    expect(boot.kind).toBe("CONNEXION");
    expect((await backing.getScope("u1"))?.lockedAt).not.toBeNull();
    expect(await backing.getCurrent()).toBeNull();
    const raw = await backing.openRaw("u1");
    expect(await raw.cache.get("clients")).toBeNull();
  });
});

describe("stockage de l'appareil plein ou en panne (revue I4)", () => {
  it("première écriture refusée (quota) → session en mémoire, l'application reste en ligne", async () => {
    const { startOfflineSession } = await import("./session.js");
    const backing = createMemoryOfflineStore();
    backing.putScope = async () => {
      throw new DOMException("plein", "QuotaExceededError");
    };
    const s = await startOfflineSession({ backing, userId: "u1", organizationId: null, api: fakeApi(async () => worker("u1")), onSession: () => undefined });
    expect(s.volatile).toBe(true);
    await s.store.outbox.put({ ...item("x") });
    expect(await s.store.outbox.count()).toBe(1);
    s.close();
  });
});
