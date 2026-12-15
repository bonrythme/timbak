import type { FieldReportDTO, QuoteDetailDto } from "@timbak/shared";
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client.js";
import { createMemoryOfflineStore } from "./memory-store.js";
import { openScope } from "./scopes.js";
import type { LocalDraft, OutboxItem, ScopedStore } from "./store.js";
import { createSyncEngine, mergeServerReply, type SyncApi } from "./sync.js";

/* T3.2 (ADR-039) — moteur de synchronisation, sur le stockage en mémoire et une fausse API. */
const item = (id: string, o: Partial<OutboxItem> = {}): OutboxItem => ({
  id,
  missionId: "m1",
  kind: "PHOTO",
  blob: new Blob([new Uint8Array([1])], { type: "image/jpeg" }),
  capturedAtLocal: Date.parse("2026-12-15T10:00:00Z"),
  durationMs: null,
  state: "A_ENVOYER",
  attempts: 0,
  nextTryAt: 0,
  problem: null,
  sentAt: null,
  ...o,
});
const input = (site: string) => ({ clientId: null, site, note: null, validityDays: 30, depositBp: null, lines: [] });
const draft = (localDraftId: string, o: Partial<LocalDraft> = {}): LocalDraft => ({
  localDraftId,
  quoteId: null,
  input: input("Chez Payet"),
  editedAtLocal: Date.parse("2026-12-15T10:00:00Z"),
  baseEditedAt: null,
  dirty: true,
  state: "A_SYNCHRONISER",
  problem: null,
  copyOf: null,
  attempts: 0,
  nextTryAt: 0,
  ...o,
});
const report = { id: "r" } as unknown as FieldReportDTO;
const quote = (id: string, editedAt: string) => ({ id, editedAt }) as unknown as QuoteDetailDto;

async function setup(api: Partial<SyncApi>, clock = { now: Date.parse("2026-12-15T12:00:00Z") }) {
  const store = await openScope(createMemoryOfflineStore(), "u1", "o1");
  const full: SyncApi = {
    sendReport: vi.fn(async () => report),
    syncQuote: vi.fn(async () => quote("q1", "2026-12-15T12:00:00.000Z")),
    clockOffset: () => null,
    ...api,
  };
  const onSession = vi.fn();
  const engine = createSyncEngine({ store, api: full, now: () => clock.now, onChange: () => undefined, onSession, schedule: false });
  return { store, api: full, engine, onSession, clock };
}
const state = async (s: ScopedStore, id: string) => (await s.outbox.get(id))!;

describe("file des remontées", () => {
  it("envoi réussi → ENVOYE, binaire retiré ; heure de prise corrigée de l'écart", async () => {
    const sendReport = vi.fn(async () => report);
    const { store, engine } = await setup({ sendReport, clockOffset: () => -3_600_000 });
    await store.outbox.put(item("a"));
    await engine.run();
    expect(await state(store, "a")).toMatchObject({ state: "ENVOYE", blob: null });
    expect(sendReport).toHaveBeenCalledWith("m1", expect.objectContaining({ id: "a", capturedAt: "2026-12-15T09:00:00.000Z" }), expect.anything());
  });

  it("réseau coupé : 3 passages → 3 essais, rien perdu", async () => {
    const { store, engine, clock } = await setup({ sendReport: vi.fn(async () => Promise.reject(new ApiError(0, "RESEAU"))) });
    await store.outbox.put(item("a"));
    for (let i = 0; i < 3; i++) {
      await engine.run();
      clock.now += 10 * 60_000;
    }
    expect(await state(store, "a")).toMatchObject({ state: "A_ENVOYER", attempts: 3 });
    expect((await state(store, "a")).blob).not.toBeNull();
  });

  it("appareil hors ligne : aucun essai, aucun essai compté (une longue coupure ne rend rien définitif)", async () => {
    const sendReport = vi.fn(async () => report);
    const store = await openScope(createMemoryOfflineStore(), "u1", "o1");
    let net = false;
    const engine = createSyncEngine({ store, api: { sendReport, syncQuote: vi.fn(), clockOffset: () => null }, onChange: () => undefined, onSession: vi.fn(), schedule: false, isOnline: () => net });
    await store.outbox.put(item("a"));
    for (let i = 0; i < 30; i++) await engine.run();
    expect(sendReport).not.toHaveBeenCalled();
    expect(await state(store, "a")).toMatchObject({ state: "A_ENVOYER", attempts: 0 });
    net = true;
    await engine.run();
    expect(await state(store, "a")).toMatchObject({ state: "ENVOYE" });
  });

  it("retour du réseau (resume) : un élément en délai d'attente repart tout de suite, essais gardés", async () => {
    let fail = true;
    const sendReport = vi.fn(async () => (fail ? Promise.reject(new ApiError(0, "RESEAU")) : report));
    const { store, engine } = await setup({ sendReport });
    await store.outbox.put(item("a"));
    await engine.run();
    expect(await state(store, "a")).toMatchObject({ attempts: 1 });
    fail = false;
    await engine.run(); // pas encore l'heure du nouvel essai
    expect(sendReport).toHaveBeenCalledTimes(1);
    engine.resume();
    await engine.run();
    expect(await state(store, "a")).toMatchObject({ state: "ENVOYE" });
  });

  it("refus définitif (409) → PAS_ENVOYE, plus jamais rappelé", async () => {
    const sendReport = vi.fn(async () => Promise.reject(new ApiError(409, "FERMEE")));
    const { store, engine, clock } = await setup({ sendReport });
    await store.outbox.put(item("a"));
    await engine.run();
    clock.now += 3_600_000;
    await engine.run();
    expect(sendReport).toHaveBeenCalledTimes(1);
    expect(await state(store, "a")).toMatchObject({ state: "PAS_ENVOYE", problem: "FERMEE" });
  });

  it("429 avec Retry-After 120 → passage arrêté, essai non compté, reprise après 120 s", async () => {
    let calls = 0;
    const sendReport = vi.fn(async () => {
      calls++;
      if (calls === 1) throw new ApiError(429, "TROP_D_ENVOIS", 120_000);
      return report;
    });
    const { store, engine, clock } = await setup({ sendReport });
    await store.outbox.put(item("a", { capturedAtLocal: 1 }));
    await store.outbox.put(item("b", { capturedAtLocal: 2 }));
    await engine.run();
    expect(sendReport).toHaveBeenCalledTimes(1);
    expect(await state(store, "a")).toMatchObject({ state: "A_ENVOYER", attempts: 0 });
    clock.now += 119_000;
    await engine.run();
    expect(sendReport).toHaveBeenCalledTimes(1);
    clock.now += 2_000;
    await engine.run();
    expect((await store.outbox.list()).map((i) => i.state)).toEqual(["ENVOYE", "ENVOYE"]);
  });

  it("401 → onSession une fois, arrêt du passage", async () => {
    const sendReport = vi.fn(async () => Promise.reject(new ApiError(401, "NON_CONNECTE")));
    const { store, engine, onSession } = await setup({ sendReport });
    await store.outbox.put(item("a", { capturedAtLocal: 1 }));
    await store.outbox.put(item("b", { capturedAtLocal: 2 }));
    await engine.run();
    expect(onSession).toHaveBeenCalledTimes(1);
    expect(sendReport).toHaveBeenCalledTimes(1);
    expect(await state(store, "a")).toMatchObject({ state: "A_ENVOYER", attempts: 0 });
  });

  it("20 échecs → définitif « toujours pas parti »", async () => {
    const { store, engine, clock } = await setup({ sendReport: vi.fn(async () => Promise.reject(new ApiError(503, "ERREUR"))) });
    await store.outbox.put(item("a", { attempts: 19 }));
    await engine.run();
    expect(await state(store, "a")).toMatchObject({ state: "PAS_ENVOYE", problem: "TOUJOURS_PAS_PARTI", attempts: 20 });
    clock.now += 3_600_000;
  });

  it("deux passages simultanés → un seul appel par élément", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const sendReport = vi.fn(async () => {
      await gate;
      return report;
    });
    const { store, engine } = await setup({ sendReport });
    await store.outbox.put(item("a"));
    const p1 = engine.run();
    const p2 = engine.run();
    release();
    await Promise.all([p1, p2]);
    await engine.run();
    expect(sendReport).toHaveBeenCalledTimes(1);
  });

  it("une prise PROGRAMME (bandeau Annuler en cours) n'est pas envoyée", async () => {
    const sendReport = vi.fn(async () => report);
    const { store, engine } = await setup({ sendReport });
    await store.outbox.put(item("a", { state: "PROGRAMME" }));
    await engine.run();
    expect(sendReport).not.toHaveBeenCalled();
  });
});

describe("brouillons de devis", () => {
  it("synchronisé → quoteId et version du serveur retenus, plus rien à envoyer", async () => {
    const { store, engine } = await setup({});
    await store.drafts.put(draft("d1"));
    await engine.run();
    expect(await store.drafts.get("d1")).toMatchObject({ quoteId: "q1", baseEditedAt: "2026-12-15T12:00:00.000Z", dirty: false, state: "SYNCHRONISE" });
  });

  it("VERSION_PLUS_RECENTE → l'original reprend la version du serveur, la version de l'appareil devient une copie", async () => {
    const syncQuote = vi.fn(async (d: LocalDraft) => {
      if (d.quoteId === "q1") throw new ApiError(409, "VERSION_PLUS_RECENTE");
      return quote("q2", "2026-12-15T12:00:00.000Z");
    });
    const { store, engine } = await setup({ syncQuote });
    await store.drafts.put(draft("d1", { quoteId: "q1", baseEditedAt: "2026-12-15T08:00:00.000Z", input: input("Version appareil") }));
    await engine.run();
    const all = await store.drafts.list();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ copyOf: "q1", problem: "VERSION_PLUS_RECENTE", quoteId: "q2", input: input("Version appareil") });
    expect(all[0]!.localDraftId).not.toBe("d1");
  });

  it("BROUILLON_ABANDONNE → pas de copie, « pas enregistré »", async () => {
    const { store, engine } = await setup({ syncQuote: vi.fn(async () => Promise.reject(new ApiError(409, "BROUILLON_ABANDONNE"))) });
    await store.drafts.put(draft("d1"));
    await engine.run();
    expect(await store.drafts.list()).toEqual([expect.objectContaining({ localDraftId: "d1", state: "PAS_ENREGISTRE", problem: "BROUILLON_ABANDONNE" })]);
  });

  it("frappe pendant l'envoi : la réponse du serveur n'efface pas la modification faite entre-temps", () => {
    const sent = draft("d1", { input: input("v1"), editedAtLocal: 100 });
    const current = draft("d1", { input: input("v2"), editedAtLocal: 200 });
    const merged = mergeServerReply(current, sent, quote("q1", "2026-12-15T12:00:00.000Z"));
    expect(merged).toMatchObject({ quoteId: "q1", baseEditedAt: "2026-12-15T12:00:00.000Z", input: input("v2"), dirty: true, state: "A_SYNCHRONISER" });
    expect(mergeServerReply(sent, sent, quote("q1", "x"))).toMatchObject({ dirty: false, state: "SYNCHRONISE" });
  });
});

describe("écritures concurrentes sur l'appareil (revue I2)", () => {
  it("saisie enregistrée pendant que la réponse du serveur est rangée : la saisie reste, à renvoyer", async () => {
    const { scopedFromRaw } = await import("./store.js");
    const { saveLocalDraft } = await import("./drafts.js");
    // Magasin brut dont les lectures rendent la valeur lue tout de suite mais répondent 10 ms plus tard.
    const data = new Map<string, unknown>();
    const raw = {
      getAll: async <T,>(s: string) => [...data.entries()].filter(([k]) => k.startsWith(`${s}/`)).map(([, v]) => v as T),
      get: async <T,>(s: string, k: string) => {
        const v = data.get(`${s}/${k}`) as T | undefined;
        await new Promise((r) => setTimeout(r, 10));
        return v;
      },
      put: async <T,>(s: string, k: string, v: T) => void data.set(`${s}/${k}`, v),
      delete: async (s: string, k: string) => void data.delete(`${s}/${k}`),
      clear: async (s: string) => [...data.keys()].filter((k) => k.startsWith(`${s}/`)).forEach((k) => data.delete(k)),
    };
    const store = scopedFromRaw(raw);
    await store.drafts.put(draft("d1", { input: input("v1") }));
    let reply!: (q: QuoteDetailDto) => void;
    const syncQuote = vi.fn(() => new Promise<QuoteDetailDto>((r) => (reply = r)));
    const engine = createSyncEngine({ store, api: { sendReport: vi.fn(), syncQuote, clockOffset: () => null }, now: () => 1, onChange: () => undefined, onSession: vi.fn(), schedule: false });
    const pass = engine.run();
    await vi.waitFor(() => expect(syncQuote).toHaveBeenCalled());
    const save = saveLocalDraft(store, { localDraftId: "d1", quoteId: null, input: input("v2"), baseEditedAt: null }, 500);
    reply(quote("q1", "2026-12-15T12:00:00.000Z"));
    await Promise.all([pass, save]);
    expect(await store.drafts.get("d1")).toMatchObject({ input: input("v2"), dirty: true, state: "A_SYNCHRONISER", quoteId: "q1", baseEditedAt: "2026-12-15T12:00:00.000Z" });
  });
});

describe("arrêt du moteur (revue I5)", () => {
  it("stop() pendant un passage : l'envoi en cours est interrompu, rien d'autre ne part, aucun 401 signalé", async () => {
    let started!: () => void;
    const first = new Promise<void>((r) => (started = r));
    const sendReport = vi.fn((_m: string, _r: unknown, signal?: AbortSignal) => {
      started();
      return new Promise<FieldReportDTO>((_ok, ko) => signal?.addEventListener("abort", () => ko(new ApiError(0, "ARRETE"))));
    });
    const { store, engine, onSession } = await setup({ sendReport });
    await store.outbox.put(item("a", { capturedAtLocal: 1 }));
    await store.outbox.put(item("b", { capturedAtLocal: 2 }));
    const pass = engine.run();
    await first;
    engine.stop();
    await pass;
    expect(sendReport).toHaveBeenCalledTimes(1);
    expect(onSession).not.toHaveBeenCalled();
    expect(await state(store, "a")).toMatchObject({ state: "A_ENVOYER", attempts: 0 });
  });
});

describe("« Réessayer » après « Toujours pas parti » (choix de Nicolas du 15/12)", () => {
  it("remet le compteur à 0 et relance ; jamais sur un refus du serveur", async () => {
    const { retryStuck } = await import("./sync.js");
    const { store } = await setup({});
    await store.outbox.put(item("a", { state: "PAS_ENVOYE", attempts: 20, problem: "TOUJOURS_PAS_PARTI", nextTryAt: 999 }));
    await store.outbox.put(item("b", { state: "PAS_ENVOYE", attempts: 0, problem: "FERMEE" }));
    expect(await retryStuck(store, "a")).toBe(true);
    expect(await state(store, "a")).toMatchObject({ state: "A_ENVOYER", attempts: 0, nextTryAt: 0, problem: null });
    expect(await retryStuck(store, "b")).toBe(false);
    expect(await state(store, "b")).toMatchObject({ state: "PAS_ENVOYE", problem: "FERMEE" });
  });
});
