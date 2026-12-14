import { describe, expect, it } from "vitest";
import { QUOTE_STATUSES, canQuoteTransition, displayState } from "./status.js";

describe("canQuoteTransition", () => {
  const allowed = new Set(["BROUILLON>SIGNE", "SIGNE>ACCEPTE", "SIGNE>REFUSE", "SIGNE>REMPLACE", "ACCEPTE>ANNULE"]);
  for (const from of QUOTE_STATUSES)
    for (const to of QUOTE_STATUSES)
      it(`${from} → ${to}`, () => expect(canQuoteTransition(from, to)).toBe(allowed.has(`${from}>${to}`)));
});

describe("displayState", () => {
  it("signé et encore valable : en attente", () => expect(displayState("SIGNE", "2026-12-20", "2026-12-20")).toBe("EN_ATTENTE"));
  it("signé et date passée : expiré", () => expect(displayState("SIGNE", "2026-12-20", "2026-12-21")).toBe("EXPIRE"));
  it("les autres statuts ne changent pas", () => {
    expect(displayState("BROUILLON", null, "2026-12-21")).toBe("BROUILLON");
    expect(displayState("ACCEPTE", "2020-01-01", "2026-12-21")).toBe("ACCEPTE");
    expect(displayState("ANNULE", "2020-01-01", "2026-12-21")).toBe("ANNULE");
  });
});
