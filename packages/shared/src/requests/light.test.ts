import { describe, expect, it } from "vitest";
import { DEFAULT_PLANNING_RULES } from "../planning/rules.js";
import { requestLight, searchDuration, type LightInput, type ResolvedLine } from "./light.js";

/* Feu tricolore d'une demande (T4.1 étape 2, ADR-045, conception § 7.5) : calculé par le code, jamais par l'assistant. */
const slot = (iso: string) => ({ start: new Date(iso), end: new Date(new Date(iso).getTime() + 3_600_000) });
const SLOT = slot("2026-12-17T05:00:00Z");
const LATER = slot("2026-12-23T05:00:00Z");
const article = (o: Partial<ResolvedLine> = {}): ResolvedLine => ({ itemId: "i1", label: "Carrelage", qtyMilli: 10_000, unit: "M2", kind: "ARTICLE", sellableMilli: 50_000, restockDays: null, durationMinutes: null, ...o });
const service = (o: Partial<ResolvedLine> = {}): ResolvedLine => ({ itemId: "s1", label: "Pose", qtyMilli: 2_000, unit: "HEURE", kind: "PRESTATION", sellableMilli: null, restockDays: null, durationMinutes: null, ...o });
const calls: string[] = [];
const input = (o: Partial<LightInput> = {}): LightInput => ({
  lines: [article(), service()],
  clear: true,
  workTimeKnown: true,
  today: "2026-12-16",
  windowTo: "2026-12-30",
  slotInWindow: SLOT,
  slotFrom: (date) => {
    calls.push(date);
    return LATER;
  },
  ...o,
});

describe("requestLight", () => {
  it("tout relié, en stock, un créneau dans la période → Prête (vert) avec ce créneau", () => {
    expect(requestLight(input())).toEqual({ light: "VERT", slot: SLOT });
  });

  it("article qui manque avec délai connu → orange, créneau cherché après le délai", () => {
    calls.length = 0;
    const r = requestLight(input({ lines: [article({ sellableMilli: 4_000, restockDays: 5 }), service()] }));
    expect(r).toEqual({ light: "ORANGE", reason: "STOCK", missing: ["Carrelage"], restockKnown: true, slot: LATER });
    expect(calls).toEqual(["2026-12-21"]);
  });

  it("même article sur deux lignes : quantités additionnées pour le stock (3 + 4 pour 5 en stock → à commander, nommé une fois)", () => {
    const r = requestLight(input({ lines: [article({ qtyMilli: 3_000, sellableMilli: 5_000, restockDays: 5 }), article({ qtyMilli: 4_000, sellableMilli: 5_000, restockDays: 5 })] }));
    expect(r).toMatchObject({ light: "ORANGE", reason: "STOCK", missing: ["Carrelage"] });
  });

  it("article qui manque sans délai → orange « à commander, délai inconnu », aucune date inventée", () => {
    expect(requestLight(input({ lines: [article({ sellableMilli: 0 })] }))).toEqual({ light: "ORANGE", reason: "STOCK", missing: ["Carrelage"], restockKnown: false, slot: null });
  });

  it("le plus long délai des articles manquants compte", () => {
    calls.length = 0;
    requestLight(input({ lines: [article({ sellableMilli: 0, restockDays: 3 }), article({ itemId: "i2", label: "Colle", sellableMilli: 0, restockDays: 9 })] }));
    expect(calls).toEqual(["2026-12-25"]);
  });

  it("aucun créneau dans la période → orange, premier créneau après la période", () => {
    calls.length = 0;
    expect(requestLight(input({ slotInWindow: null }))).toEqual({ light: "ORANGE", reason: "PLANNING", missing: [], restockKnown: true, slot: LATER });
    expect(calls).toEqual(["2026-12-31"]);
  });

  it("jours et horaires inconnus → orange « Indiquez vos jours et horaires »", () => {
    expect(requestLight(input({ workTimeKnown: false, slotInWindow: null }))).toEqual({ light: "ORANGE", reason: "HORAIRES", missing: [], restockKnown: true, slot: null });
  });

  it("à préciser (rouge) : pas clair, aucune ligne, ligne non reliée, quantité absente ou illisible", () => {
    expect(requestLight(input({ clear: false }))).toEqual({ light: "ROUGE", reason: "PAS_CLAIR" });
    expect(requestLight(input({ lines: [] }))).toEqual({ light: "ROUGE", reason: "VIDE" });
    expect(requestLight(input({ lines: [article(), service({ itemId: null })] }))).toEqual({ light: "ROUGE", reason: "NON_RELIE" });
    expect(requestLight(input({ lines: [article({ qtyMilli: null })] }))).toEqual({ light: "ROUGE", reason: "QUANTITE" });
  });

  it("une prestation ou un article sans stock suivi n'est jamais « manquant »", () => {
    expect(requestLight(input({ lines: [service({ qtyMilli: 100_000 })] })).light).toBe("VERT");
  });
});

describe("searchDuration", () => {
  const rules = { ...DEFAULT_PLANNING_RULES, defaultDurationMinutes: 90 };
  it("heures, jours, durée habituelle, durée par défaut ; arrondi au quart d'heure", () => {
    expect(searchDuration([article(), service()], rules)).toEqual({ minutes: 120 });
    expect(searchDuration([service({ qtyMilli: 2_500, unit: "JOUR" })], rules)).toEqual({ days: 3 });
    expect(searchDuration([article({ durationMinutes: 25, qtyMilli: 2_000 })], rules)).toEqual({ minutes: 60 });
    expect(searchDuration([service({ qtyMilli: 50 })], rules)).toEqual({ minutes: 15 });
    expect(searchDuration([article()], rules)).toEqual({ minutes: 90 });
    expect(searchDuration([], rules)).toEqual({ minutes: 90 });
    expect(searchDuration([service({ qtyMilli: 40_000 })], rules)).toEqual({ minutes: 1440 });
  });
});
