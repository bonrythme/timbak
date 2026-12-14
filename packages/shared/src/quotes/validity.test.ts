import { describe, expect, it } from "vitest";
import { isExpired, parisDate, validUntil } from "./validity.js";

describe("parisDate", () => {
  it("23 h 30 UTC le 31/12 = 1er janvier à Paris", () => expect(parisDate(new Date("2026-12-31T23:30:00Z"))).toBe("2027-01-01"));
  it("22 h 30 UTC en été = lendemain à Paris", () => expect(parisDate(new Date("2026-07-14T22:30:00Z"))).toBe("2026-07-15"));
});

describe("validUntil", () => {
  it("+30 jours", () => expect(validUntil("2026-12-13", 30)).toBe("2027-01-12"));
  it("à cheval sur le changement d'heure", () => expect(validUntil("2026-03-20", 10)).toBe("2026-03-30"));
  it("année bissextile", () => expect(validUntil("2028-02-28", 1)).toBe("2028-02-29"));
  it("refuse une durée hors bornes", () => {
    expect(() => validUntil("2026-12-13", 0)).toThrow();
    expect(() => validUntil("2026-12-13", 366)).toThrow();
  });
});

describe("isExpired", () => {
  it("le dernier jour est encore valable", () => expect(isExpired("2026-12-20", "2026-12-20")).toBe(false));
  it("le lendemain est expiré", () => expect(isExpired("2026-12-20", "2026-12-21")).toBe(true));
});
