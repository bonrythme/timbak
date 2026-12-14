import { describe, expect, it } from "vitest";
import { availableNet, bankPosition, urssafDue } from "./available.js";

describe("mon disponible", () => {
  it("solde en banque : somme des derniers soldes de chaque compte, à la date du plus ancien", () => {
    expect(bankPosition([{ accountId: "a", cents: 400_000, on: "2026-03-31" }, { accountId: "b", cents: 23_118, on: "2026-03-28" }])).toEqual({ cents: 423_118, on: "2026-03-28" });
    expect(bankPosition([])).toBeNull();
  });

  it("cotisations : déclarées non payées au total figé, les autres estimées (environ), payées exclues", () => {
    const r = urssafDue([
      { start: "2026-02-01", end: "2026-02-28", declaredCents: 61_200, estimatedCents: 99_999, paid: false },
      { start: "2026-03-01", end: "2026-03-31", declaredCents: null, estimatedCents: 23_300, paid: false },
      { start: "2026-01-01", end: "2026-01-31", declaredCents: 58_000, estimatedCents: 58_000, paid: true },
    ]);
    expect(r).toEqual({ cents: 84_500, declaredCents: 61_200, estimatedCents: 23_300 });
  });

  it("disponible = banque − cotisations − TVA ; relevé de plus de 7 jours signalé", () => {
    const bank = { cents: 423_118, on: "2026-03-31" };
    expect(availableNet({ bank, urssafCents: 84_500, vatCents: 31_000, today: "2026-04-07" })).toEqual({
      bankCents: 423_118,
      asOf: "2026-03-31",
      urssafCents: 84_500,
      vatCents: 31_000,
      availableCents: 307_618,
      stale: false,
    });
    expect(availableNet({ bank, urssafCents: 0, vatCents: null, today: "2026-04-08" })).toMatchObject({ availableCents: 423_118, vatCents: null, urssafCents: 0, stale: true });
  });

  it("aucun relevé : pas de disponible", () => {
    expect(availableNet({ bank: null, urssafCents: 10, vatCents: 10, today: "2026-04-01" })).toBeNull();
  });
});
