import { describe, expect, it } from "vitest";
import type { MicroSettings } from "./declaration.js";
import type { LedgerLine } from "./ledger.js";
import { thresholdGauges } from "./thresholds.js";
import { THRESHOLDS } from "./thresholds-data.js";

const s: MicroSettings = { territory: "REUNION", microActivity: "SERVICES_BIC", secondMicroActivity: null, cfpCategory: "ARTISAN", vlOption: false, activityStart: "2020-01-01", declarationPeriod: "MENSUELLE" };
const line = (date: string, BIEN: number, SERVICE: number): LedgerLine => ({
  id: `${date}${BIEN}${SERVICE}`,
  source: "PAIEMENT",
  date,
  amountCents: BIEN + SERVICE,
  method: "VIREMENT",
  invoiceId: null,
  nature: null,
  clientLabel: null,
  reference: null,
  baseCents: BIEN + SERVICE,
  byNature: { BIEN, SERVICE },
});
const find = (g: ReturnType<typeof thresholdGauges>, family: string, scope: string) => g.find((x) => x.family === family && x.scope === scope)!;

describe("seuils de l'année", () => {
  it("cumul de l'année civile seulement, jusqu'à aujourd'hui", () => {
    const g = thresholdGauges([line("2025-12-31", 0, 999_999), line("2026-03-01", 0, 1_000_000), line("2026-12-20", 0, 5)], THRESHOLDS, s, false, "2026-06-30");
    expect(find(g, "TVA", "SERVICES")).toMatchObject({ cumulCents: 1_000_000, baseLimitCents: 3_750_000, majoreLimitCents: 4_125_000, level: "OK" });
    expect(find(g, "MICRO", "SERVICES")).toMatchObject({ cumulCents: 1_000_000, baseLimitCents: 8_360_000, majoreLimitCents: null });
  });
  it("« proche » dès 80 % du seuil de base, puis dépassements", () => {
    const at = (cents: number) => find(thresholdGauges([line("2026-02-01", 0, cents)], THRESHOLDS, s, false, "2026-06-30"), "TVA", "SERVICES").level;
    expect(at(2_999_999)).toBe("OK");
    expect(at(3_000_000)).toBe("PROCHE");
    expect(at(3_750_001)).toBe("DEPASSE_BASE");
    expect(at(4_125_001)).toBe("DEPASSE_MAJORE");
  });
  it("date estimée au rythme des 90 derniers jours ; aucune sous 30 jours d'historique ou après le 31 décembre", () => {
    const lines = [line("2026-04-02", 0, 900_000), line("2026-05-15", 0, 900_000), line("2026-06-30", 0, 900_000)];
    // 27 000 € sur 90 jours = 300 € par jour ; reste 10 500 € → 35 jours.
    expect(find(thresholdGauges(lines, THRESHOLDS, s, false, "2026-06-30"), "TVA", "SERVICES").estimatedOn).toBe("2026-08-04");
    expect(find(thresholdGauges([line("2026-06-20", 0, 900_000)], THRESHOLDS, { ...s, activityStart: "2026-06-15" }, false, "2026-06-30"), "TVA", "SERVICES").estimatedOn).toBeNull();
    expect(find(thresholdGauges([line("2026-04-02", 0, 100)], THRESHOLDS, s, false, "2026-06-30"), "TVA", "SERVICES").estimatedOn).toBeNull();
  });
  it("activité mixte : global (ventes + prestations) au plafond ventes ET prestations au plafond services", () => {
    const g = thresholdGauges([line("2026-03-01", 6_000_000, 3_800_000)], THRESHOLDS, { ...s, microActivity: "VENTE", secondMicroActivity: "SERVICES_BIC" }, false, "2026-06-30");
    expect(find(g, "TVA", "GLOBAL")).toMatchObject({ cumulCents: 9_800_000, baseLimitCents: 8_500_000, level: "DEPASSE_MAJORE" });
    expect(find(g, "TVA", "SERVICES")).toMatchObject({ cumulCents: 3_800_000, baseLimitCents: 3_750_000, level: "DEPASSE_BASE" });
    expect(find(g, "MICRO", "GLOBAL")).toMatchObject({ baseLimitCents: 20_310_000 });
    expect(find(g, "MICRO", "SERVICES")).toMatchObject({ baseLimitCents: 8_360_000 });
  });
  it("vente seule : une jauge globale aux seuils des ventes", () => {
    const g = thresholdGauges([], THRESHOLDS, { ...s, microActivity: "VENTE" }, false, "2026-06-30");
    expect(g.map((x) => [x.family, x.scope, x.baseLimitCents])).toEqual([
      ["TVA", "GLOBAL", 8_500_000],
      ["MICRO", "GLOBAL", 20_310_000],
    ]);
  });
  it("année de création : plafond micro au prorata des jours (exemple service-public : 31/01/2026 → 186 407 €), pas la TVA", () => {
    const g = thresholdGauges([], THRESHOLDS, { ...s, microActivity: "VENTE", activityStart: "2026-01-31" }, false, "2026-06-30");
    expect(find(g, "MICRO", "GLOBAL").baseLimitCents).toBe(18_640_700);
    expect(find(g, "TVA", "GLOBAL").baseLimitCents).toBe(8_500_000);
  });
  it("TVA déjà facturée, ou territoire sans TVA : jauge de TVA « non applicable »", () => {
    expect(find(thresholdGauges([], THRESHOLDS, s, true, "2026-06-30"), "TVA", "SERVICES")).toMatchObject({ unavailable: "NON_APPLICABLE" });
    expect(find(thresholdGauges([], THRESHOLDS, { ...s, territory: "GUYANE" }, false, "2026-06-30"), "TVA", "SERVICES")).toMatchObject({ unavailable: "NON_APPLICABLE" });
  });
  it("seuil absent de la table : « non disponible », jamais deviné", () => {
    expect(find(thresholdGauges([], [], s, false, "2026-06-30"), "MICRO", "SERVICES")).toMatchObject({ unavailable: "SEUIL_INCONNU", baseLimitCents: null });
  });
});
