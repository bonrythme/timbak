import { describe, expect, it } from "vitest";
import { activityLabel, daysUntil, dueLabel, gaugeTitle, periodLabel, thresholdSentence, type Gauge } from "./micro-label.js";

const gauge = (over: Partial<Gauge>): Gauge => ({
  family: "TVA",
  scope: "GLOBAL",
  cumulCents: 0,
  baseLimitCents: 8_500_000,
  majoreLimitCents: 9_350_000,
  ratioBp: 0,
  estimatedOn: null,
  level: "OK",
  unavailable: null,
  ...over,
});

describe("libellés « Mes chiffres »", () => {
  it("période : mois ou trimestre", () => {
    expect(periodLabel({ start: "2026-10-01", end: "2026-12-31" })).toBe("4e trimestre 2026");
    expect(periodLabel({ start: "2026-01-01", end: "2026-03-31" })).toBe("1er trimestre 2026");
    expect(periodLabel({ start: "2026-11-01", end: "2026-11-30" })).toBe("novembre 2026");
  });
  it("échéance et jours restants", () => {
    expect(dueLabel("2027-01-31")).toBe("avant le 31/01/2027");
    expect(daysUntil("2026-12-14", "2026-12-21")).toBe(7);
    expect(daysUntil("2026-12-14", "2026-12-10")).toBe(-4);
  });
  it("activités", () => {
    expect(activityLabel("VENTE")).toBe("Ventes de marchandises");
    expect(activityLabel("SERVICES_BIC")).toBe("Prestations de services");
    expect(activityLabel("LIBERAL_BNC")).toBe("Activité libérale");
  });
  it("titres des jauges", () => {
    expect(gaugeTitle(gauge({}), false)).toBe("Franchise de TVA");
    expect(gaugeTitle(gauge({}), true)).toBe("Franchise de TVA : toute l'activité");
    expect(gaugeTitle(gauge({ scope: "SERVICES" }), true)).toBe("Franchise de TVA : prestations");
    expect(gaugeTitle(gauge({ family: "MICRO" }), false)).toBe("Plafond de la micro-entreprise");
  });
  it("ce qui se passe si on dépasse, en une phrase", () => {
    expect(thresholdSentence(gauge({}), 2026)).toBe("Au-delà de 85 000 €, vous facturerez la TVA au 1er janvier 2027. Au-delà de 93 500 €, dès le jour du dépassement.");
    expect(thresholdSentence(gauge({ level: "DEPASSE_BASE" }), 2026)).toBe("Seuil dépassé : vous facturerez la TVA au 1er janvier 2027, ou dès le jour où vous dépasserez 93 500 €.");
    expect(thresholdSentence(gauge({ level: "DEPASSE_MAJORE" }), 2026)).toBe("Vous devez facturer la TVA dès aujourd'hui.");
    expect(thresholdSentence(gauge({ unavailable: "NON_APPLICABLE" }), 2026)).toBe("Vous facturez déjà la TVA : ce seuil ne vous concerne pas.");
    expect(thresholdSentence(gauge({ unavailable: "SEUIL_INCONNU", baseLimitCents: null }), 2026)).toBe("Seuil pas encore disponible pour votre territoire.");
    expect(thresholdSentence(gauge({ family: "MICRO", baseLimitCents: 20_310_000, majoreLimitCents: null }), 2026)).toBe(
      "Au-delà de 203 100 € deux années de suite, vous quittez la micro-entreprise.",
    );
    expect(thresholdSentence(gauge({ family: "MICRO", level: "DEPASSE_BASE", baseLimitCents: 20_310_000, majoreLimitCents: null }), 2026)).toBe(
      "Plafond dépassé cette année : s'il l'est encore en 2027, vous quitterez la micro-entreprise au 1er janvier 2028.",
    );
  });
});
