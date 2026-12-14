import { describe, expect, it } from "vitest";
import { fingerprint, newLines, type KnownImport } from "./dedup.js";
import type { ParsedLine } from "./types.js";

const L = (operationOn: string, amountCents: number, label = "VIR M HOAREAU", bankRef: string | null = null): ParsedLine => ({ operationOn, label, amountCents, bankRef });
const known = (format: KnownImport["format"], start: string, end: string, lines: ParsedLine[], withdrawn = false): KnownImport => ({ format, period: { start, end }, withdrawn, lines });
const P = (lines: ParsedLine[]) => ({ start: lines.map((l) => l.operationOn).sort()[0]!, end: lines.map((l) => l.operationOn).sort().at(-1)! });

describe("empreinte", () => {
  it("date + montant + libellé en majuscules sans accents, espaces simplifiés", () => {
    expect(fingerprint(L("2026-11-12", 45_000, "  Vir  m Hoarau   éclairage "))).toBe("2026-11-12|45000|VIR M HOARAU ECLAIRAGE");
  });
});

describe("doublons au réimport", () => {
  it("Review Focus 1 : CSV qui chevauche, deux opérations identiques le même jour : ni fusionnées ni doublées ; une 3e est ajoutée", () => {
    const first = [L("2026-11-10", 1_000, "CB BOULANGERIE"), L("2026-11-12", 450, "CB CAFE"), L("2026-11-12", 450, "CB CAFE")];
    const k = [known("CSV", "2026-11-10", "2026-11-12", first)];
    const again = [L("2026-11-12", 450, "CB CAFE"), L("2026-11-12", 450, "CB CAFE"), L("2026-11-13", 2_000, "VIR X")];
    const r = newLines(again, "CSV", P(again), k);
    expect(r.add).toEqual([L("2026-11-13", 2_000, "VIR X")]);
    expect(r.skipped.map((s) => s.reason)).toEqual(["DEJA_IMPORTEE", "DEJA_IMPORTEE"]);
    const third = [L("2026-11-12", 450, "CB CAFE"), L("2026-11-12", 450, "CB CAFE"), L("2026-11-12", 450, "CB CAFE")];
    expect(newLines(third, "CSV", P(third), k).add).toEqual([L("2026-11-12", 450, "CB CAFE")]);
    // Premier import avec les deux : deux lignes, jamais une seule.
    expect(newLines(first, "CSV", P(first), []).add).toHaveLength(3);
  });

  it("le même fichier importé deux fois : rien de nouveau", () => {
    const lines = [L("2026-11-03", 120_000, "VIR SARL BOIS DOUX"), L("2026-11-12", 45_000)];
    expect(newLines(lines, "CSV", P(lines), [known("CSV", "2026-11-03", "2026-11-12", lines)]).add).toEqual([]);
  });

  it("OFX : l'identifiant de la banque fait foi, même si le libellé change", () => {
    const k = [known("OFX", "2026-11-01", "2026-11-15", [L("2026-11-12", 45_000, "VIR M HOAREAU", "A1")])];
    const inc = [L("2026-11-12", 45_000, "VIREMENT M HOAREAU", "A1"), L("2026-11-12", 45_000, "VIR M HOAREAU", "A2")];
    const r = newLines(inc, "OFX", { start: "2026-11-01", end: "2026-11-20" }, k);
    expect(r.add.map((l) => l.bankRef)).toEqual(["A2"]);
  });

  it("Review Focus 2 : PDF puis CSV de la même période : jours intérieurs ignorés, jours de bord comparés sur date + montant", () => {
    const pdf = known("PDF", "2026-11-01", "2026-11-30", [L("2026-11-01", 5_000, "PRLV ASSURANCE"), L("2026-11-12", 45_000, "VIR M HOAREAU"), L("2026-11-30", 7_000, "CB GARAGE")]);
    const csv = [
      L("2026-11-01", 5_000, "PRELEVEMENT ASSURANCE PRO"), // bord, même date et montant : déjà là
      L("2026-11-01", 9_900, "CB PAPETERIE"), // bord, montant inconnu : ajoutée (l'après-midi du 1er)
      L("2026-11-12", 45_000, "VIREMENT M HOAREAU"), // intérieur : ignorée
      L("2026-11-20", 1_234, "CB INCONNUE"), // intérieur : ignorée même si inconnue
      L("2026-11-30", 7_000, "CB GARAGE DU PORT"), // bord : déjà là
      L("2026-12-01", 3_000, "VIR CLIENT"), // hors de la période du PDF : ajoutée
    ];
    const r = newLines(csv, "CSV", P(csv), [pdf]);
    expect(r.add.map((l) => l.label)).toEqual(["CB PAPETERIE", "VIR CLIENT"]);
    expect(r.skipped.map((s) => [s.line.label, s.reason])).toEqual([
      ["PRELEVEMENT ASSURANCE PRO", "DEJA_IMPORTEE"],
      ["VIREMENT M HOAREAU", "JOUR_COUVERT"],
      ["CB INCONNUE", "JOUR_COUVERT"],
      ["CB GARAGE DU PORT", "DEJA_IMPORTEE"],
    ]);
  });

  it("PDF puis OFX de la même période : jours de bord comparés sur date + montant, jamais doublés", () => {
    const pdf = [L("2026-03-01", 45_000, "VIR M HOARAU"), L("2026-03-15", -1_240, "CB BOULANGERIE"), L("2026-03-31", -61_200, "PRLV URSSAF")];
    const k = [known("PDF", "2026-03-01", "2026-03-31", pdf)];
    const ofx = [L("2026-03-01", 45_000, "VIREMENT DE M HOARAU", "F1"), L("2026-03-15", -1_240, "PAIEMENT CB", "F2"), L("2026-03-31", -61_200, "PRELEVEMENT URSSAF", "F3"), L("2026-03-31", 9_900, "VIR NOUVEAU", "F4")];
    const r = newLines(ofx, "OFX", { start: "2026-03-01", end: "2026-03-31" }, k);
    expect(r.add).toEqual([L("2026-03-31", 9_900, "VIR NOUVEAU", "F4")]);
    expect(r.skipped.map((s) => s.reason)).toEqual(["DEJA_IMPORTEE", "JOUR_COUVERT", "DEJA_IMPORTEE"]);
  });

  it("un import retiré libère ses jours et ses opérations", () => {
    const lines = [L("2026-11-12", 45_000)];
    const r = newLines(lines, "CSV", P(lines), [known("PDF", "2026-11-01", "2026-11-30", lines, true), known("CSV", "2026-11-12", "2026-11-12", lines, true)]);
    expect(r.add).toEqual(lines);
  });
});
