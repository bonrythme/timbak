import { LOCK_DAYS, MAX_OUTBOX } from "@timbak/shared";
import { describe, expect, it } from "vitest";
import { createMemoryOfflineStore } from "./memory-store.js";
import { lockScope, openScope, ScopeLocked, sweepLockedScopes, unlockScope } from "./scopes.js";
import { OfflineFull, type LocalDraft, type OutboxItem } from "./store.js";

/* T3.2 (ADR-039) — contrat du stockage sur l'appareil, prouvé sur l'adaptateur mémoire. */
const DAY = 86_400_000;
const item = (id: string, o: Partial<OutboxItem> = {}): OutboxItem => ({
  id,
  missionId: "m1",
  kind: "PHOTO",
  blob: new Blob([new Uint8Array([1, 2, 3])], { type: "image/jpeg" }),
  capturedAtLocal: 1_000,
  durationMs: null,
  state: "A_ENVOYER",
  attempts: 0,
  nextTryAt: 0,
  problem: null,
  sentAt: null,
  ...o,
});
const draft = (localDraftId: string, o: Partial<LocalDraft> = {}): LocalDraft => ({
  localDraftId,
  quoteId: null,
  input: { clientId: null, site: null, note: null, validityDays: 30, depositBp: null, lines: [] },
  editedAtLocal: 1_000,
  baseEditedAt: null,
  dirty: true,
  state: "A_SYNCHRONISER",
  problem: null,
  copyOf: null,
  attempts: 0,
  nextTryAt: 0,
  ...o,
});

describe("file d'envoi", () => {
  it("plafond de 100 non envoyés ; les envoyés ne comptent pas", async () => {
    const store = createMemoryOfflineStore();
    const s = await openScope(store, "u1", "o1");
    for (let i = 0; i < MAX_OUTBOX; i++) await s.outbox.put(item(`a${i}`));
    await expect(s.outbox.put(item("trop"))).rejects.toBeInstanceOf(OfflineFull);
    for (let i = 0; i < MAX_OUTBOX; i++) await s.outbox.markSent(`a${i}`, 5_000);
    await s.outbox.put(item("nouveau"));
    expect(await s.outbox.countUnsent()).toBe(1);
  });

  it("markSent retire le binaire et garde les métadonnées", async () => {
    const s = await openScope(createMemoryOfflineStore(), "u1", "o1");
    await s.outbox.put(item("x"));
    await s.outbox.markSent("x", 7_000);
    const got = await s.outbox.get("x");
    expect(got).toMatchObject({ state: "ENVOYE", sentAt: 7_000, blob: null });
  });

  it("recover repasse PROGRAMME et ENVOI en A_ENVOYER ; le reste ne bouge pas", async () => {
    const s = await openScope(createMemoryOfflineStore(), "u1", "o1");
    await s.outbox.put(item("p", { state: "PROGRAMME", capturedAtLocal: 1 }));
    await s.outbox.put(item("e", { state: "ENVOI", capturedAtLocal: 2 }));
    await s.outbox.put(item("k", { state: "PAS_ENVOYE", problem: "TROP_ANCIENNE", capturedAtLocal: 3 }));
    await s.outbox.recover();
    expect((await s.outbox.list()).map((i) => [i.id, i.state])).toEqual([
      ["p", "A_ENVOYER"],
      ["e", "A_ENVOYER"],
      ["k", "PAS_ENVOYE"],
    ]);
    expect(await s.outbox.countPending()).toBe(2);
  });

  it("cache.clear ne touche pas la file ni les brouillons", async () => {
    const s = await openScope(createMemoryOfflineStore(), "u1", "o1");
    await s.outbox.put(item("x"));
    await s.drafts.put(draft("d"));
    await s.cache.set("missions", [1, 2], 9_000);
    expect(await s.cache.get("missions")).toEqual({ value: [1, 2], fetchedAt: 9_000 });
    await s.cache.clear();
    expect(await s.cache.get("missions")).toBeNull();
    expect(await s.outbox.count()).toBe(1);
    expect((await s.drafts.list()).length).toBe(1);
  });
});

describe("cloisonnement par personne", () => {
  it("deux personnes ne se voient pas ; wipe n'efface que la personne visée", async () => {
    const store = createMemoryOfflineStore();
    const a = await openScope(store, "u1", "o1");
    const b = await openScope(store, "u2", null);
    await a.outbox.put(item("a"));
    await b.outbox.put(item("b"));
    await a.drafts.put(draft("da"));
    expect((await b.outbox.list()).map((i) => i.id)).toEqual(["b"]);
    expect(await b.drafts.list()).toEqual([]);
    await store.wipe("u1");
    expect(await (await openScope(store, "u1", "o1")).outbox.count()).toBe(0);
    expect(await b.outbox.count()).toBe(1);
    expect((await store.listScopes()).map((x) => x.userId).sort()).toEqual(["u1", "u2"]);
  });

  it("verrouillé (401) → ouverture refusée jusqu'au déverrouillage par la même personne", async () => {
    const store = createMemoryOfflineStore();
    const s = await openScope(store, "u1", "o1");
    await s.outbox.put(item("x"));
    await lockScope(store, "u1", 1_000);
    await expect(openScope(store, "u1", "o1")).rejects.toBeInstanceOf(ScopeLocked);
    await unlockScope(store, "u1");
    expect(await (await openScope(store, "u1", "o1")).outbox.count()).toBe(1);
  });

  it("verrouillé depuis 7 jours + 1 ms → effacé ; 7 jours − 1 ms → gardé", async () => {
    const store = createMemoryOfflineStore();
    await (await openScope(store, "old", "o1")).outbox.put(item("x"));
    await (await openScope(store, "young", "o1")).outbox.put(item("y"));
    await lockScope(store, "old", 0);
    await lockScope(store, "young", 2);
    const now = LOCK_DAYS * DAY + 1;
    await sweepLockedScopes(store, now);
    expect((await store.listScopes()).map((x) => x.userId)).toEqual(["young"]);
  });

  it("brouillons : plafond de 50 non synchronisés", async () => {
    const s = await openScope(createMemoryOfflineStore(), "u1", "o1");
    for (let i = 0; i < 50; i++) await s.drafts.put(draft(`d${i}`));
    await expect(s.drafts.put(draft("trop"))).rejects.toBeInstanceOf(OfflineFull);
    await s.drafts.put(draft("d3", { input: { clientId: null, site: "modifié", note: null, validityDays: 30, depositBp: null, lines: [] } }));
    expect((await s.drafts.get("d3"))?.input.site).toBe("modifié");
  });

  it("couple courant mémorisé avec le jeton, puis oublié", async () => {
    const store = createMemoryOfflineStore();
    await store.setCurrent({ userId: "u1", organizationId: "o1" });
    expect(await store.getCurrent()).toEqual({ userId: "u1", organizationId: "o1" });
    await store.setCurrent(null);
    expect(await store.getCurrent()).toBeNull();
  });
});

describe("IndexedDB indisponible", () => {
  it("ouverture refusée (navigation privée, quota) → OfflineUnavailable, jamais une exception muette", async () => {
    const { createIndexedDbOfflineStore } = await import("./indexeddb-store.js");
    const { OfflineUnavailable } = await import("./store.js");
    const refusing = {
      open: () => {
        throw new Error("SecurityError");
      },
    } as unknown as IDBFactory;
    await expect(openScope(createIndexedDbOfflineStore(refusing), "u1", "o1")).rejects.toBeInstanceOf(OfflineUnavailable);
    await expect(openScope(createIndexedDbOfflineStore(undefined), "u1", "o1")).rejects.toBeInstanceOf(OfflineUnavailable);
  });
});
