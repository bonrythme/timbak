import { describe, expect, it } from "vitest";
import { frDate, frDateParis, quoteStateLabel } from "./quote-label.js";

describe("libellés des devis", () => {
  it("dates en français", () => {
    expect(frDate("2026-12-02")).toBe("02/12/2026");
    // 23 h 30 UTC le 31/12 = déjà le 01/01 à Paris.
    expect(frDateParis("2026-12-31T23:30:00.000Z")).toBe("01/01/2027");
  });
  it("états : ambre en attente, vert accepté, jamais de rouge", () => {
    expect(quoteStateLabel("EN_ATTENTE", "2027-01-12")).toEqual({ text: "Signé, en attente du client", tone: "pending" });
    expect(quoteStateLabel("ACCEPTE", null).tone).toBe("ok");
    expect(quoteStateLabel("EXPIRE", "2026-12-02")).toEqual({ text: "Expiré le 02/12/2026", tone: "neutral" });
    for (const s of ["BROUILLON", "REFUSE", "REMPLACE", "ANNULE"] as const) expect(quoteStateLabel(s, null).tone).toBe("neutral");
  });
});
