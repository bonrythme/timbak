import { describe, expect, it } from "vitest";
import { wishedWindow } from "./wished.js";

describe("wishedWindow (période souhaitée, fixée à la réception)", () => {
  it("dès que possible : 14 jours ; cette semaine : jusqu'au dimanche ; ce mois-ci : jusqu'à la fin du mois", () => {
    expect(wishedWindow({ kind: "ASAP" }, "2026-12-16")).toEqual({ kind: "ASAP", date: null, from: "2026-12-16", to: "2026-12-30" });
    expect(wishedWindow({ kind: "SEMAINE" }, "2026-12-16")).toEqual({ kind: "SEMAINE", date: null, from: "2026-12-16", to: "2026-12-20" });
    expect(wishedWindow({ kind: "SEMAINE" }, "2026-12-20")).toEqual({ kind: "SEMAINE", date: null, from: "2026-12-20", to: "2026-12-20" });
    expect(wishedWindow({ kind: "MOIS" }, "2026-12-16")).toEqual({ kind: "MOIS", date: null, from: "2026-12-16", to: "2026-12-31" });
    expect(wishedWindow({ kind: "MOIS" }, "2028-02-10")).toEqual({ kind: "MOIS", date: null, from: "2028-02-10", to: "2028-02-29" });
  });
  it("à une date précise : ce jour seul ; date passée → dès que possible ; date trop lointaine bornée à 1 an", () => {
    expect(wishedWindow({ kind: "DATE", date: "2026-12-22" }, "2026-12-16")).toEqual({ kind: "DATE", date: "2026-12-22", from: "2026-12-22", to: "2026-12-22" });
    expect(wishedWindow({ kind: "DATE", date: "2026-12-10" }, "2026-12-16")).toEqual({ kind: "ASAP", date: null, from: "2026-12-16", to: "2026-12-30" });
    expect(wishedWindow({ kind: "DATE", date: null }, "2026-12-16").kind).toBe("ASAP");
    expect(wishedWindow({ kind: "DATE", date: "2029-01-01" }, "2026-12-16").kind).toBe("ASAP");
  });
});
