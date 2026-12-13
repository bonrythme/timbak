import { describe, expect, it } from "vitest";
import { isoDateSchema } from "./schemas.js";
import { urssafPeriod } from "./urssaf-period.js";

const reu = (start: string, date: string) => urssafPeriod("REUNION", start, date);

describe("urssafPeriod", () => {
  it("métropole : toujours le cas général", () => {
    expect(urssafPeriod("FR_METRO", "2026-03-15", "2026-03-15")).toBe("ALL");
    expect(urssafPeriod("FR_METRO", "2020-01-01", "2030-01-01")).toBe("ALL");
  });
  it("Réunion, début le 15/03/2026", () => {
    expect(reu("2026-03-15", "2026-03-15")).toBe("DOM_P1");
    expect(reu("2026-03-15", "2027-12-31")).toBe("DOM_P1");
    expect(reu("2026-03-15", "2028-01-01")).toBe("DOM_P2");
    expect(reu("2026-03-15", "2028-12-31")).toBe("DOM_P2");
    expect(reu("2026-03-15", "2029-01-01")).toBe("DOM_P3");
  });
  it("Réunion, début le 10/11/2026", () => {
    expect(reu("2026-11-10", "2028-09-30")).toBe("DOM_P1");
    expect(reu("2026-11-10", "2028-10-01")).toBe("DOM_P2");
    expect(reu("2026-11-10", "2028-12-31")).toBe("DOM_P2");
    expect(reu("2026-11-10", "2029-01-01")).toBe("DOM_P3");
  });
  it("Réunion, débuts en bord de trimestre ou d'année", () => {
    expect(reu("2026-03-31", "2027-12-31")).toBe("DOM_P1");
    expect(reu("2026-03-31", "2028-01-01")).toBe("DOM_P2");
    expect(reu("2026-12-31", "2028-09-30")).toBe("DOM_P1");
    expect(reu("2026-12-31", "2028-10-01")).toBe("DOM_P2");
    expect(reu("2026-01-01", "2027-12-31")).toBe("DOM_P1");
    expect(reu("2026-01-01", "2028-01-01")).toBe("DOM_P2");
  });
  it("refuse une date antérieure au début d'activité", () => {
    expect(() => reu("2026-03-15", "2026-03-14")).toThrow();
  });
  it("refuse une date mal formée", () => {
    expect(() => reu("2026-02-30", "2026-03-14")).toThrow();
    expect(isoDateSchema.safeParse("2026-02-30").success).toBe(false);
    expect(isoDateSchema.safeParse("2026-1-5").success).toBe(false);
    expect(isoDateSchema.safeParse("2028-02-29").success).toBe(true);
    expect(isoDateSchema.safeParse("2027-02-29").success).toBe(false);
    expect(isoDateSchema.safeParse("0000-01-01").success).toBe(false);
    expect(isoDateSchema.safeParse("1999-12-31").success).toBe(false);
    expect(isoDateSchema.safeParse("2000-01-01").success).toBe(true);
  });
});
