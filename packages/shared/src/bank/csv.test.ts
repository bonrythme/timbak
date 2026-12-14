import { describe, expect, it } from "vitest";
import { guessMapping, parseCsv, splitCsv } from "./csv.js";
import { CSV_BANQUE_EN_LIGNE, CSV_BANQUE_TRADITIONNELLE, CSV_NEOBANQUE } from "./fixtures.js";

describe("découpage CSV", () => {
  it("guillemets, guillemets doublés, retour à la ligne dans un champ, CRLF", () => {
    expect(splitCsv('a;"b ""c""";"d\ne"\r\nf;g;h', ";")).toEqual([
      ["a", 'b "c"', "d\ne"],
      ["f", "g", "h"],
    ]);
  });
});

describe("relevés CSV", () => {
  it("néobanque : réglages devinés, montant signé, pas de solde, période = dates min et max", () => {
    const r = parseCsv(CSV_NEOBANQUE, null);
    expect(r.separator).toBe(",");
    expect(r.mapping).not.toBeNull();
    expect(r.lines).toEqual([
      { operationOn: "2026-11-14", label: "PRLV URSSAF COTISATIONS", amountCents: -61_200, bankRef: null },
      { operationOn: "2026-11-12", label: "VIR M HOAREAU FACTURE F-2026-0042", amountCents: 45_000, bankRef: null },
      { operationOn: "2026-11-12", label: "VIR M HOAREAU FACTURE F-2026-0042", amountCents: 45_000, bankRef: null },
      { operationOn: "2026-11-03", label: "VIR SARL BOIS DOUX", amountCents: 120_000, bankRef: null },
    ]);
    expect(r.balance).toBeNull();
    expect(r.period).toEqual({ start: "2026-11-03", end: "2026-11-14" });
    expect(r.errors).toEqual([]);
  });

  it("banque en ligne : point-virgule, virgule décimale, solde lu sur la ligne la plus récente", () => {
    const r = parseCsv(CSV_BANQUE_EN_LIGNE, null);
    expect(r.separator).toBe(";");
    expect(r.lines.map((l) => l.amountCents)).toEqual([-61_200, 45_000, 120_000]);
    expect(r.lines[2]!.label).toBe("VIR SARL BOIS DOUX éclairage");
    expect(r.balance).toEqual({ cents: 423_118, on: "2026-11-14" });
  });

  it("banque traditionnelle : en-têtes sautés, JJ/MM/AAAA, débit et crédit, libellé sur deux lignes", () => {
    const r = parseCsv(CSV_BANQUE_TRADITIONNELLE, null);
    expect(r.mapping?.headerRow).toBe(5);
    expect(r.lines).toEqual([
      { operationOn: "2026-11-14", label: "PRELEVEMENT URSSAF COTISATIONS", amountCents: -61_200, bankRef: null },
      { operationOn: "2026-11-12", label: "VIREMENT EN VOTRE FAVEUR M HOAREAU F-2026-0042", amountCents: 45_000, bankRef: null },
      { operationOn: "2026-11-03", label: "VIR SARL BOIS DOUX", amountCents: 120_000, bankRef: null },
    ]);
    expect(r.balance).toBeNull();
  });

  it("réglages donnés par le dirigeant : utilisés tels quels", () => {
    const mapping = guessMapping(parseCsv(CSV_NEOBANQUE, null).rows)!;
    const r = parseCsv(CSV_NEOBANQUE, { ...mapping, label: 1 });
    expect(r.lines[0]!.label).toBe("URSSAF");
  });

  it("aucune colonne reconnue : pas de lignes, réglages à demander, aperçu fourni", () => {
    const r = parseCsv("a;b;c\n1;2;3\n4;5;6", null);
    expect(r.mapping).toBeNull();
    expect(r.lines).toEqual([]);
    expect(r.preview.length).toBeGreaterThan(0);
  });

  it("ligne illisible ou à 0 € : signalée, pas importée ; lignes vides ignorées", () => {
    const r = parseCsv("Date;Libellé;Montant\n12/11/2026;A;10,00\n;;\n32/11/2026;B;5,00\n13/11/2026;C;abc\n14/11/2026;D;0,00", null);
    expect(r.lines.map((l) => l.label)).toEqual(["A"]);
    expect(r.errors.map((e) => [e.row, e.reason])).toEqual([
      [3, "DATE_ILLISIBLE"],
      [4, "MONTANT_ILLISIBLE"],
      [5, "MONTANT_NUL"],
    ]);
  });
});
