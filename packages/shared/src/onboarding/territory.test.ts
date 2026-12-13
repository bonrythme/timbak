import { describe, expect, it } from "vitest";
import { isCorsica, suggestTerritory } from "./territory.js";

describe("territoire suggéré d'après le code postal", () => {
  it("outre-mer et métropole", () => {
    expect(suggestTerritory("97400")).toBe("REUNION");
    expect(suggestTerritory("97110")).toBe("GUADELOUPE");
    expect(suggestTerritory("97200")).toBe("MARTINIQUE");
    expect(suggestTerritory("97300")).toBe("GUYANE");
    expect(suggestTerritory("97600")).toBe("MAYOTTE");
    expect(suggestTerritory("75011")).toBe("FR_METRO");
  });
  it("la Corse est rattachée à la métropole, et signalée", () => {
    expect(suggestTerritory("20000")).toBe("FR_METRO");
    expect(isCorsica("20000")).toBe(true);
    expect(isCorsica("75011")).toBe(false);
  });
  it("code postal invalide : rien", () => {
    expect(suggestTerritory("9740")).toBeNull();
    expect(suggestTerritory("97500")).toBeNull();
  });
});
