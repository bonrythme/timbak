import { describe, expect, it } from "vitest";
import { einvoiceIsConnected, leavesSettings, microProfile } from "./facts.js";

describe("faits de la barre latérale (T4.4)", () => {
  it("régime micro : null hors micro, taux de TVA du plus fort au plus faible, sans doublon", () => {
    expect(microProfile({ taxes: null } as never)).toBeNull();
    const taxes = {
      answers: { isMicro: true, chargesVat: "YES", secondMicroActivity: null, microActivity: "VENTE" },
      rates: [
        { tax: "TVA", rateBp: 550 },
        { tax: "TVA", rateBp: 2000 },
        { tax: "TVA", rateBp: 550 },
        { tax: "URSSAF", rateBp: 1230 },
      ],
    };
    expect(microProfile({ taxes } as never)).toEqual({ chargesVat: true, mixed: false, sellsGoods: true, vatRates: [2000, 550] });
    expect(microProfile({ taxes: { ...taxes, answers: { ...taxes.answers, chargesVat: "NO" } } } as never)?.vatRates).toEqual([]);
  });

  it("plateforme branchée : active ou à reconnecter seulement", () => {
    expect(einvoiceIsConnected("ACTIF")).toBe(true);
    expect(einvoiceIsConnected("A_RECONNECTER")).toBe(true);
    for (const s of ["AUCUN", "EN_VERIFICATION", "NON_INSCRIT", "DEBRANCHE"] as const) expect(einvoiceIsConnected(s)).toBe(false);
  });

  it("relire les faits en sortant d'un réglage, pas en passant d'un réglage à un autre", () => {
    expect(leavesSettings("parcours", "reglages")).toBe(true);
    expect(leavesSettings("recues-reglage", "recues")).toBe(true);
    expect(leavesSettings("parcours", "recues-reglage")).toBe(false);
    expect(leavesSettings("devis", "factures")).toBe(false);
  });
});
