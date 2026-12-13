import { describe, expect, it } from "vitest";
import { suggestTradePack, TRADE_PACK_LABELS } from "./trade-pack.js";

describe("métier suggéré d'après le code d'activité", () => {
  it("nomenclature 2008", () => {
    expect(suggestTradePack("NAFRev2", "43.22A")).toBe("CHANTIER");
    expect(suggestTradePack("NAFRev2", "4520A")).toBe("COMMANDE");
    expect(suggestTradePack("NAFRev2", "69.20Z")).toBe("DOSSIER");
    expect(suggestTradePack("NAFRev2", "95.21Z")).toBe("INTERVENTION");
    expect(suggestTradePack("NAFRev2", "01.11Z")).toBeNull();
  });
  it("nomenclature 2025 (en vigueur au 1er janvier 2027)", () => {
    expect(suggestTradePack("NAF2025", "43.22A")).toBe("CHANTIER");
    expect(suggestTradePack("NAF2025", "45.20A")).toBeNull();
    expect(suggestTradePack("NAF2025", "47.71Z")).toBe("COMMANDE");
  });
  it("code mal formé : rien", () => {
    expect(suggestTradePack("NAFRev2", "4")).toBeNull();
    expect(suggestTradePack("NAFRev2", "AB.CDE")).toBeNull();
  });
  it("libellés au singulier et au pluriel", () => {
    expect(TRADE_PACK_LABELS.CHANTIER).toEqual({ singular: "Chantier", plural: "Chantiers" });
  });
});
