import { describe, expect, it } from "vitest";
import { comparisonPeriod, inProgress, monthsEnding, parsePeriod, previousMonths, sameMonthLastYear } from "./period.js";

describe("périodes d'analyse", () => {
  it("mois et trimestres civils seulement", () => {
    expect(parsePeriod("2026-12-01", "2026-12-31")).toEqual({ kind: "MOIS", start: "2026-12-01", end: "2026-12-31" });
    expect(parsePeriod("2026-02-01", "2026-02-28")).toEqual({ kind: "MOIS", start: "2026-02-01", end: "2026-02-28" });
    expect(parsePeriod("2026-10-01", "2026-12-31")).toEqual({ kind: "TRIMESTRE", start: "2026-10-01", end: "2026-12-31" });
    expect(parsePeriod("2026-11-01", "2027-01-31")).toBeNull();
    expect(parsePeriod("2026-12-02", "2026-12-31")).toBeNull();
    expect(parsePeriod("2026-12-01", "2026-12-30")).toBeNull();
    expect(parsePeriod("2026-02-01", "2026-02-29")).toBeNull();
    expect(parsePeriod("2026-13-01", "2026-13-31")).toBeNull();
    expect(parsePeriod("x", "y")).toBeNull();
  });

  it("mois en cours : mêmes jours du mois d'avant ; mois fini : mois d'avant entier", () => {
    const dec = parsePeriod("2026-12-01", "2026-12-31")!;
    expect(inProgress(dec, "2026-12-14")).toBe(true);
    expect(inProgress(dec, "2026-12-31")).toBe(true);
    expect(inProgress(dec, "2027-01-01")).toBe(false);
    expect(comparisonPeriod(dec, "2026-12-14")).toEqual({ kind: "MOIS", start: "2026-11-01", end: "2026-11-14" });
    expect(comparisonPeriod(dec, "2027-01-03")).toEqual({ kind: "MOIS", start: "2026-11-01", end: "2026-11-30" });
    // 31 mars en cours → borné au 28 février.
    expect(comparisonPeriod(parsePeriod("2027-03-01", "2027-03-31")!, "2027-03-31")).toEqual({ kind: "MOIS", start: "2027-02-01", end: "2027-02-28" });
    expect(comparisonPeriod(parsePeriod("2027-01-01", "2027-01-31")!, "2027-01-10")).toEqual({ kind: "MOIS", start: "2026-12-01", end: "2026-12-10" });
  });

  it("trimestre en cours : même nombre de jours du trimestre d'avant", () => {
    const q4 = parsePeriod("2026-10-01", "2026-12-31")!;
    expect(comparisonPeriod(q4, "2026-11-15")).toEqual({ kind: "TRIMESTRE", start: "2026-07-01", end: "2026-08-15" });
    expect(comparisonPeriod(q4, "2027-02-01")).toEqual({ kind: "TRIMESTRE", start: "2026-07-01", end: "2026-09-30" });
  });

  it("12 mois finissant au mois de la fin de période ; mois précédents ; même mois l'an dernier", () => {
    const m = monthsEnding("2026-12-31", 12);
    expect(m).toHaveLength(12);
    expect(m[0]).toEqual({ kind: "MOIS", start: "2026-01-01", end: "2026-01-31" });
    expect(m[11]).toEqual({ kind: "MOIS", start: "2026-12-01", end: "2026-12-31" });
    expect(previousMonths(parsePeriod("2027-01-01", "2027-01-31")!, 3).map((p) => p.start)).toEqual(["2026-10-01", "2026-11-01", "2026-12-01"]);
    expect(sameMonthLastYear(parsePeriod("2027-01-01", "2027-01-31")!)).toEqual({ kind: "MOIS", start: "2026-01-01", end: "2026-01-31" });
  });
});
