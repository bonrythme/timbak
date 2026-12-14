import { describe, expect, it } from "vitest";
import { decimalToCents, readReceivedInvoice } from "./received.js";

const base = () => ({
  number: "F2026-1182",
  issue_date: "2026-12-12",
  payment_due_date: "2027-01-11",
  type_code: 380,
  currency_code: "EUR",
  seller: { name: "Leroy Pro", legal_registration_identifier: { value: "732829320", scheme: "0002" } },
  totals: { total_without_vat: "1045.00", total_vat_amount: { value: "209.00", currency_code: "EUR" }, total_with_vat: "1254.00", amount_due_for_payment: "1254.00" },
  vat_break_down: [{ vat_category_code: "S", vat_category_rate: "20.00", vat_category_taxable_amount: "1045.00", vat_category_tax_amount: "209.00" }],
});

describe("decimalToCents", () => {
  it.each([
    ["1254.00", 125400],
    ["12.5", 1250],
    ["7", 700],
    ["-30.10", -3010],
    ["0.010", 1],
    ["1 254,00", null],
    ["0.005", null],
    ["abc", null],
    ["", null],
    ["1e3", null],
    ["9999999999999.99", null],
  ])("%s → %s", (text, cents) => {
    expect(decimalToCents(text)).toBe(cents);
  });
});

describe("readReceivedInvoice", () => {
  it("facture juste : champs recopiés, montants en centimes, TVA par taux", () => {
    expect(readReceivedInvoice(base())).toEqual({
      sellerName: "Leroy Pro",
      sellerSiren: "732829320",
      number: "F2026-1182",
      issueDate: "2026-12-12",
      dueDate: "2027-01-11",
      currency: "EUR",
      isCreditNote: false,
      totalHtCents: 104500,
      totalVatCents: 20900,
      totalTtcCents: 125400,
      vat: [{ rateBp: 2000, baseCents: 104500, vatCents: 20900 }],
      amountsToCheck: false,
    });
  });

  it("avoir (type 381) : montants rendus négatifs", () => {
    const r = readReceivedInvoice({ ...base(), type_code: 381 });
    expect(r.isCreditNote).toBe(true);
    expect([r.totalHtCents, r.totalVatCents, r.totalTtcCents]).toEqual([-104500, -20900, -125400]);
    expect(r.vat).toEqual([{ rateBp: 2000, baseCents: -104500, vatCents: -20900 }]);
    expect(r.amountsToCheck).toBe(false);
  });

  it("totaux faux → à vérifier, jamais corrigés", () => {
    const e = base();
    e.totals.total_with_vat = "1254.01";
    const r = readReceivedInvoice(e);
    expect(r.totalTtcCents).toBe(125401);
    expect(r.amountsToCheck).toBe(true);
  });

  it("somme des TVA par taux différente du total → à vérifier", () => {
    const e = base();
    e.vat_break_down[0]!.vat_category_tax_amount = "208.00";
    expect(readReceivedInvoice(e).amountsToCheck).toBe(true);
  });

  it("3 décimales non nulles → montant inconnu, à vérifier", () => {
    const e = base();
    e.totals.total_without_vat = "1045.005";
    const r = readReceivedInvoice(e);
    expect(r.totalHtCents).toBeNull();
    expect(r.amountsToCheck).toBe(true);
  });

  it("autre devise que l'euro → à vérifier, et aucun montant gardé (les colonnes sont en centimes d'euro)", () => {
    const r = readReceivedInvoice({ ...base(), currency_code: "USD" });
    expect(r.amountsToCheck).toBe(true);
    expect(r.currency).toBe("USD");
    expect([r.totalHtCents, r.totalVatCents, r.totalTtcCents, r.vat]).toEqual([null, null, null, []]);
  });

  it("TVA absente (franchise) : total TVA nul accepté", () => {
    const e = { ...base(), totals: { total_without_vat: "100.00", total_with_vat: "100.00", amount_due_for_payment: "100.00" }, vat_break_down: [{ vat_category_code: "E", vat_category_rate: "0", vat_category_taxable_amount: "100.00", vat_category_tax_amount: "0.00" }] };
    const r = readReceivedInvoice(e);
    expect([r.totalHtCents, r.totalVatCents, r.totalTtcCents, r.amountsToCheck]).toEqual([10000, 0, 10000, false]);
  });

  it.each([[{}], [null], ["texte"], [[]], [{ totals: "x", vat_break_down: "y", seller: 3 }]])("données étranges %j : aucun plantage, à vérifier", (en) => {
    const r = readReceivedInvoice(en);
    expect(r.amountsToCheck).toBe(true);
    expect(r.totalTtcCents).toBeNull();
  });

  it("textes nettoyés et bornés ; SIREN et dates invalides ignorés", () => {
    const r = readReceivedInvoice({ ...base(), number: "F\u0007-1", issue_date: "12/12/2026", seller: { name: "X".repeat(500), legal_registration_identifier: { value: "12345", scheme: "0002" } } });
    expect(r.number).toBe("F-1");
    expect(r.sellerName).toHaveLength(200);
    expect(r.sellerSiren).toBeNull();
    expect(r.issueDate).toBeNull();
  });

  it("SIREN pris dans l'adresse électronique 0225 si l'identifiant légal manque", () => {
    const r = readReceivedInvoice({ ...base(), seller: { name: "A", electronic_address: { scheme: "0225", value: "732829320" } } });
    expect(r.sellerSiren).toBe("732829320");
  });
});
