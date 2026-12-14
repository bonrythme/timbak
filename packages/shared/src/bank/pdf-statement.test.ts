import { describe, expect, it } from "vitest";
import { balanceGap, STATEMENT_JSON_SCHEMA, toStatement } from "./pdf-statement.js";

const raw = (over: Record<string, unknown> = {}) => ({
  isBankStatement: true,
  openingBalanceText: "3 912,40",
  closingBalanceText: "4 231,18",
  periodStartText: "01/11/2026",
  periodEndText: "30/11/2026",
  accountEndText: "N° 00012345678",
  lines: [
    { dateText: "03/11", label: "VIR SARL BOIS DOUX", amountText: "1 200,00", direction: "ENTREE" },
    { dateText: "12.11", label: "VIR M HOAREAU\nF-2026-0042", amountText: "450,00", direction: "ENTREE" },
    { dateText: "14/11/2026", label: "PRLV URSSAF", amountText: "612,00", direction: "SORTIE" },
    { dateText: "20/11", label: "CB GARAGE", amountText: "719,22", direction: "SORTIE" },
  ],
  ...over,
});

describe("relevé PDF : le modèle recopie, le code convertit et contrôle", () => {
  it("schéma imposé strict : tout requis, rien d'autre", () => {
    expect(STATEMENT_JSON_SCHEMA.additionalProperties).toBe(false);
    expect([...STATEMENT_JSON_SCHEMA.required].sort()).toEqual(Object.keys(STATEMENT_JSON_SCHEMA.properties).sort());
  });

  it("montants et dates convertis (année tirée de la période), sens appliqué, libellés nettoyés", () => {
    const s = toStatement(raw());
    if ("error" in s) throw new Error(s.error);
    expect(s.openingCents).toBe(391_240);
    expect(s.closingCents).toBe(423_118);
    expect(s.period).toEqual({ start: "2026-11-01", end: "2026-11-30" });
    expect(s.last4).toBe("5678");
    expect(s.lines).toEqual([
      { operationOn: "2026-11-03", label: "VIR SARL BOIS DOUX", amountCents: 120_000, bankRef: null },
      { operationOn: "2026-11-12", label: "VIR M HOAREAU F-2026-0042", amountCents: 45_000, bankRef: null },
      { operationOn: "2026-11-14", label: "PRLV URSSAF", amountCents: -61_200, bankRef: null },
      { operationOn: "2026-11-20", label: "CB GARAGE", amountCents: -71_922, bankRef: null },
    ]);
    expect(s.problems).toEqual([]);
    expect(balanceGap(s)).toBe(0);
  });

  it("un centime faux : écart d'un centime", () => {
    const r = raw();
    (r.lines as { amountText: string }[])[3]!.amountText = "719,21";
    const s = toStatement(r);
    if ("error" in s) throw new Error(s.error);
    expect(balanceGap(s)).toBe(1);
  });

  it("relevé à cheval sur deux années : décembre en 2025, janvier en 2026", () => {
    const s = toStatement(raw({ periodStartText: "15/12/2025", periodEndText: "14/01/2026", lines: [{ dateText: "20/12", label: "A", amountText: "1,00", direction: "ENTREE" }, { dateText: "05/01", label: "B", amountText: "1,00", direction: "ENTREE" }] }));
    if ("error" in s) throw new Error(s.error);
    expect(s.lines.map((l) => l.operationOn)).toEqual(["2025-12-20", "2026-01-05"]);
  });

  it("solde débiteur recopié avec le signe moins ; ligne illisible signalée (le contrôle le révélera)", () => {
    const s = toStatement(raw({ openingBalanceText: "-120,00", lines: [{ dateText: "31/02", label: "X", amountText: "1,00", direction: "ENTREE" }, { dateText: "03/11", label: "Y", amountText: "abc", direction: "SORTIE" }] }));
    if ("error" in s) throw new Error(s.error);
    expect(s.openingCents).toBe(-12_000);
    expect(s.lines).toEqual([]);
    expect(s.problems).toEqual([
      { row: 0, reason: "DATE_ILLISIBLE" },
      { row: 1, reason: "MONTANT_ILLISIBLE" },
    ]);
  });

  it("pas un relevé, réponse hors schéma, soldes ou période illisibles : refusés", () => {
    expect(toStatement(raw({ isBankStatement: false }))).toEqual({ error: "PAS_UN_RELEVE" });
    expect(toStatement({ foo: 1 })).toEqual({ error: "ILLISIBLE" });
    expect(toStatement(raw({ closingBalanceText: "?" }))).toEqual({ error: "ILLISIBLE" });
    expect(toStatement(raw({ periodEndText: "" }))).toEqual({ error: "ILLISIBLE" });
  });
});
