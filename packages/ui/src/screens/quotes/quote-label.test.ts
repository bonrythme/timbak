import { describe, expect, it } from "vitest";
import { frDate, frDateIn, frTimeIn, quoteStateLabel } from "./quote-label.js";

describe("libellés des devis", () => {
  it("dates en français", () => {
    expect(frDate("2026-12-02")).toBe("02/12/2026");
    // 23 h 30 UTC le 31/12 = déjà le 01/01 à Paris.
    expect(frDateIn("2026-12-31T23:30:00.000Z", "Europe/Paris")).toBe("01/01/2027");
    expect(frTimeIn("2026-12-14T09:42:00.000Z", "Europe/Paris")).toBe("10:42");
    // T4.3 1c : un envoi à 09 h 00 UTC se lit 13:00 à La Réunion.
    expect(frTimeIn("2026-12-16T09:00:00.000Z", "Indian/Reunion")).toBe("13:00");
    expect(frDateIn("2026-12-16T09:00:00.000Z", "Indian/Reunion")).toBe("16/12/2026");
  });
  it("heure et jour au fuseau du territoire (T4.2)", () => {
    expect(frTimeIn("2026-12-16T05:30:00.000Z", "Indian/Reunion")).toBe("09:30");
    expect(frTimeIn("2026-12-16T05:30:00.000Z", "Europe/Paris")).toBe("06:30");
    // 21 h à La Réunion le 31/12 = 18 h à Paris ; 01 h à La Réunion le 01/01 = encore le 31/12 à Paris.
    expect(frDateIn("2026-12-31T21:00:00.000Z", "Indian/Reunion")).toBe("01/01/2027");
    expect(frDateIn("2026-12-31T21:00:00.000Z", "Europe/Paris")).toBe("31/12/2026");
    // Fuseau inconnu : heure de Paris plutôt qu'une erreur.
    expect(frTimeIn("2026-12-16T05:30:00.000Z", "Pas/UnFuseau")).toBe("06:30");
  });
  it("états : ambre en attente, vert accepté, jamais de rouge", () => {
    expect(quoteStateLabel("EN_ATTENTE", "2027-01-12")).toEqual({ text: "Signé, en attente du client", tone: "pending" });
    expect(quoteStateLabel("ACCEPTE", null).tone).toBe("ok");
    expect(quoteStateLabel("EXPIRE", "2026-12-02")).toEqual({ text: "Expiré le 02/12/2026", tone: "neutral" });
    for (const s of ["BROUILLON", "REFUSE", "REMPLACE", "ANNULE"] as const) expect(quoteStateLabel(s, null).tone).toBe("neutral");
  });
});
