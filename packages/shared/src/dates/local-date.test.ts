import { describe, expect, it } from "vitest";
import { TERRITORIES } from "../tax-rates/schemas.js";
import { addDays, DEFAULT_TIME_ZONE, localDate, TERRITORY_TIMEZONE, timeZoneOf } from "./local-date.js";

describe("date du calendrier à l'heure locale du territoire (choix de Nicolas, 14/12)", () => {
  it("chaque territoire a son fuseau", () => {
    for (const t of TERRITORIES) expect(TERRITORY_TIMEZONE[t]).toMatch(/\//);
    expect(TERRITORY_TIMEZONE.REUNION).toBe("Indian/Reunion");
    expect(TERRITORY_TIMEZONE.FR_METRO).toBe("Europe/Paris");
  });
  it("31/12 20 h 30 à Paris : déjà le 1er janvier à La Réunion", () => {
    const at = new Date("2026-12-31T20:30:00Z");
    expect(localDate(at, "REUNION")).toBe("2027-01-01");
    expect(localDate(at, "FR_METRO")).toBe("2026-12-31");
  });
  it("Antilles en retard sur Paris", () => {
    expect(localDate(new Date("2027-01-01T02:00:00Z"), "MARTINIQUE")).toBe("2026-12-31");
    expect(localDate(new Date("2027-01-01T02:00:00Z"), "FR_METRO")).toBe("2027-01-01");
  });
  it("ajout de jours au calendrier", () => {
    expect(addDays("2026-12-14", 30)).toBe("2027-01-13");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(() => addDays("pas une date", 1)).toThrow();
  });
});

describe("fuseau de l'entreprise pour les écrans (T4.3 1c, ADR-049)", () => {
  it("territoire confirmé → son fuseau", () => {
    expect(timeZoneOf("REUNION")).toBe("Indian/Reunion");
    expect(timeZoneOf("GUADELOUPE")).toBe("America/Guadeloupe");
  });
  it("territoire pas encore confirmé → Paris, jamais d'erreur", () => {
    expect(DEFAULT_TIME_ZONE).toBe("Europe/Paris");
    expect(timeZoneOf(null)).toBe("Europe/Paris");
    expect(timeZoneOf(undefined)).toBe("Europe/Paris");
  });
});
