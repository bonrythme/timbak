import { describe, expect, it } from "vitest";
import { budgetStatus, mayRun, monthKey, monthlyCapCentimes, monthStart } from "./budget.js";
import { AI_PRICES, CURRENT_PRICE_VERSION, hasPrice, usageCostMillicentimes } from "./prices.js";

const usage = (over: Partial<Parameters<typeof usageCostMillicentimes>[0]> = {}) => ({
  model: "mistral-small-latest",
  inputTokens: 0,
  outputTokens: 0,
  audioSeconds: 0,
  priceVersion: CURRENT_PRICE_VERSION,
  ...over,
});

describe("plafond mensuel (ADR-011)", () => {
  it("300 centimes pour un solo, +100 par salarié actif", () => {
    expect(monthlyCapCentimes(0)).toBe(300);
    expect(monthlyCapCentimes(3)).toBe(600);
  });
  it("refuse un nombre de salariés invalide", () => {
    expect(() => monthlyCapCentimes(-1)).toThrow();
    expect(() => monthlyCapCentimes(1.5)).toThrow();
  });
});

describe("tarifs datés", () => {
  it("1 million de jetons d'entrée Mistral Small 4 = 16 500 millièmes de centime (0,15 $ × 1,1)", () => {
    expect(usageCostMillicentimes(usage({ inputTokens: 1_000_000 }))).toBe(16_500);
  });
  it("1 million de jetons de sortie = 66 000 millièmes de centime (0,60 $ × 1,1)", () => {
    expect(usageCostMillicentimes(usage({ outputTokens: 1_000_000 }))).toBe(66_000);
  });
  it("30 s d'audio solaria-3 = 142 millièmes de centime (arrondi supérieur)", () => {
    expect(usageCostMillicentimes(usage({ model: "solaria-3", audioSeconds: 30 }))).toBe(Math.ceil((17_000 * 30) / 3600));
  });
  it("3 pages lues avec mistral-ocr-4-1 = 1 650 millièmes de centime (5 $ / 1 000 pages × 1,1)", () => {
    expect(usageCostMillicentimes(usage({ model: "mistral-ocr-4-1", pages: 3 }))).toBe(1_650);
    expect(usageCostMillicentimes(usage({ model: "mistral-ocr-latest", pages: 1 }))).toBe(550);
  });
  it("pages : négatif refusé, absent = 0 (anciennes lignes inchangées)", () => {
    expect(() => usageCostMillicentimes(usage({ model: "mistral-ocr-4-1", pages: -1 }))).toThrow();
    expect(usageCostMillicentimes(usage({ inputTokens: 1_000_000 }))).toBe(16_500);
    expect(usageCostMillicentimes(usage({ model: "mistral-ocr-4-1" }))).toBe(0);
  });
  it("un appel ordinaire ne vaut jamais 0", () => {
    expect(usageCostMillicentimes(usage({ inputTokens: 1, outputTokens: 1 }))).toBeGreaterThan(0);
  });
  it("modèle inconnu ou version inconnue → erreur, jamais un coût nul silencieux", () => {
    expect(() => usageCostMillicentimes(usage({ model: "inconnu" }))).toThrow();
    expect(() => usageCostMillicentimes(usage({ priceVersion: "1999-01-01" }))).toThrow();
    expect(hasPrice("inconnu")).toBe(false);
    expect(hasPrice("solaria-3")).toBe(true);
  });
  it("la table est gelée et chaque version porte sa source et sa date", () => {
    expect(Object.isFrozen(AI_PRICES)).toBe(true);
    for (const v of Object.values(AI_PRICES)) {
      expect(v.source.length).toBeGreaterThan(10);
      expect(v.verifiedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });
});

describe("état du budget", () => {
  it("arrondit l'utilisé au centime supérieur", () => {
    expect(budgetStatus({ usedMillicentimes: 1, capCentimes: 300 }).usedCentimes).toBe(1);
    expect(budgetStatus({ usedMillicentimes: 0, capCentimes: 300 }).usedCentimes).toBe(0);
  });
  it("seuils : 80 % alerte, 100 % dépassé", () => {
    expect(budgetStatus({ usedMillicentimes: 240_000, capCentimes: 300 })).toMatchObject({ state: "ALERTE", percentBp: 8000 });
    expect(budgetStatus({ usedMillicentimes: 239_999, capCentimes: 300 }).state).toBe("NORMAL");
    expect(budgetStatus({ usedMillicentimes: 300_000, capCentimes: 300 }).state).toBe("DEPASSE");
    expect(budgetStatus({ usedMillicentimes: 900_000, capCentimes: 300 }).percentBp).toBe(30000);
  });
  it("tâche essentielle toujours permise, facultative refusée à 100 %", () => {
    expect(mayRun("DEPASSE", true)).toBe(true);
    expect(mayRun("DEPASSE", false)).toBe(false);
    expect(mayRun("ALERTE", false)).toBe(true);
    expect(mayRun("NORMAL", false)).toBe(true);
  });
});

describe("bornes du mois (heure de Paris)", () => {
  it("31 déc. 23 h 30 UTC = 1er janv. 00 h 30 à Paris → le mois commence le 31 déc. 23 h UTC", () => {
    expect(monthStart(new Date("2026-12-31T23:30:00Z")).toISOString()).toBe("2026-12-31T23:00:00.000Z");
    expect(monthKey(new Date("2026-12-31T23:30:00Z"))).toBe("2027-01");
  });
  it("31 déc. 22 h 59 UTC est encore décembre", () => {
    expect(monthStart(new Date("2026-12-31T22:59:00Z")).toISOString()).toBe("2026-11-30T23:00:00.000Z");
    expect(monthKey(new Date("2026-12-31T22:59:00Z"))).toBe("2026-12");
  });
  it("le jour du passage à l'heure d'été, le mois commence à minuit heure d'hiver", () => {
    expect(monthStart(new Date("2026-03-29T01:30:00Z")).toISOString()).toBe("2026-02-28T23:00:00.000Z");
  });
  it("en été, minuit à Paris = 22 h UTC la veille", () => {
    expect(monthStart(new Date("2026-08-15T12:00:00Z")).toISOString()).toBe("2026-07-31T22:00:00.000Z");
  });
});
