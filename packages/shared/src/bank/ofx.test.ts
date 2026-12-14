import { describe, expect, it } from "vitest";
import { OFX_SGML, OFX_XML } from "./fixtures.js";
import { parseOfx } from "./ofx.js";

describe("relevés OFX", () => {
  it("OFX 1 (SGML) : opérations, identifiants, solde, période, 4 derniers chiffres ; entités décodées", () => {
    const r = parseOfx(OFX_SGML);
    if ("error" in r) throw new Error(r.error);
    expect(r.lines).toEqual([
      { operationOn: "2026-11-14", label: "PRLV URSSAF COTISATIONS", amountCents: -61_200, bankRef: "A1B2C3" },
      { operationOn: "2026-11-12", label: "VIR M HOAREAU FACTURE F-2026-0042", amountCents: 45_000, bankRef: "A1B2C4" },
      { operationOn: "2026-11-03", label: "VIR SARL BOIS DOUX & FILS", amountCents: 120_000, bankRef: "A1B2C5" },
    ]);
    expect(r.balance).toEqual({ cents: 423_118, on: "2026-11-15" });
    expect(r.period).toEqual({ start: "2026-11-01", end: "2026-11-15" });
    expect(r.last4).toBe("5678");
  });

  it("OFX 2 (XML) : dates avec heure, mémo identique au nom non répété", () => {
    const r = parseOfx(OFX_XML);
    if ("error" in r) throw new Error(r.error);
    expect(r.lines.map((l) => [l.operationOn, l.label, l.amountCents, l.bankRef])).toEqual([
      ["2026-11-12", "VIR M HOAREAU", 45_000, "tx-0042"],
      ["2026-11-14", "PRLV URSSAF", -61_200, "tx-0043"],
    ]);
    expect(r.balance).toEqual({ cents: 423_118, on: "2026-11-15" });
    expect(r.last4).toBe("0123");
  });

  it("pas un relevé ; plusieurs comptes dans un fichier : refusés", () => {
    expect(parseOfx("bonjour")).toEqual({ error: "PAS_UN_RELEVE" });
    const two = OFX_SGML.replace("</STMTTRNRS>", "</STMTTRNRS><STMTTRNRS><STMTRS><BANKACCTFROM><ACCTID>99998888</BANKACCTFROM><BANKTRANLIST><STMTTRN><DTPOSTED>20261101<TRNAMT>1,00<FITID>Z</STMTTRN></BANKTRANLIST></STMTRS></STMTTRNRS>");
    expect(parseOfx(two)).toEqual({ error: "PLUSIEURS_COMPTES" });
  });

  it("opération à 0 € ou illisible : signalée, pas importée ; sans période, dates min et max", () => {
    const r = parseOfx(OFX_SGML.replace("<TRNAMT>450,00", "<TRNAMT>0,00").replace("<DTPOSTED>20261103", "<DTPOSTED>hier").replace(/<DTSTART>\d+<DTEND>\d+/, ""));
    if ("error" in r) throw new Error(r.error);
    expect(r.lines.map((l) => l.bankRef)).toEqual(["A1B2C3"]);
    expect(r.errors.map((e) => e.reason)).toEqual(["MONTANT_NUL", "DATE_ILLISIBLE"]);
    expect(r.period).toEqual({ start: "2026-11-14", end: "2026-11-14" });
  });
});
