import { describe, expect, it } from "vitest";
import { documentTotals, type PricedLine } from "../documents/totals.js";
import { quoteTotals } from "../quotes/totals.js";
import { invoiceBalance, invoiceState } from "./balance.js";
import { creditableQty, creditNoteTotals } from "./credit.js";
import { dueDate, operationDateValid } from "./dates.js";
import { proposedVatNumber, sirenValid } from "./identifiers.js";
import { franchiseMention, invoiceMentions, type MentionContext } from "./mentions.js";
import { operationNature } from "./nature.js";
import { formatInvoiceNumber } from "./number.js";

describe("numéro de facture ou d'avoir", () => {
  it("F-AAAA-NNNN et A-AAAA-NNNN, 5 chiffres au-delà de 9 999", () => {
    expect(formatInvoiceNumber("F", 2026, 7)).toBe("F-2026-0007");
    expect(formatInvoiceNumber("A", 2026, 12345)).toBe("A-2026-12345");
    expect(() => formatInvoiceNumber("F", 2026, 0)).toThrow();
    expect(() => formatInvoiceNumber("F", 26, 1)).toThrow();
  });
});

describe("dates", () => {
  it("date des travaux : pas dans le futur, pas plus vieille d'un an", () => {
    expect(operationDateValid("2026-12-14", "2026-12-14")).toBe(true);
    expect(operationDateValid("2026-12-15", "2026-12-14")).toBe(false);
    expect(operationDateValid("2025-12-14", "2026-12-14")).toBe(true);
    expect(operationDateValid("2025-12-13", "2026-12-14")).toBe(false);
    expect(operationDateValid("n'importe", "2026-12-14")).toBe(false);
  });
  it("échéance = émission + délai, 0 = à réception", () => {
    expect(dueDate("2026-12-14", 30)).toBe("2027-01-13");
    expect(dueDate("2026-12-14", 0)).toBe("2026-12-14");
    expect(() => dueDate("2026-12-14", 61)).toThrow();
  });
});

describe("nature de l'opération", () => {
  it("biens, services ou les deux", () => {
    expect(operationNature(["BIEN"])).toBe("BIENS");
    expect(operationNature(["SERVICE", "SERVICE"])).toBe("SERVICES");
    expect(operationNature(["BIEN", "SERVICE"])).toBe("BIENS_ET_SERVICES");
    expect(() => operationNature([])).toThrow();
  });
});

describe("totaux communs au devis et à la facture", () => {
  it("documentTotals est la fonction des devis", () => {
    const lines: PricedLine[] = [{ qtyMilli: 3_000, unitPriceCents: 300, vatBp: 850 }];
    expect(documentTotals(lines, { chargesVat: true })).toEqual(quoteTotals(lines, { chargesVat: true }));
  });
});

describe("avoirs", () => {
  const line = { qtyMilli: 1_000, unitPriceCents: 300, vatBp: 850 };
  const invoice = documentTotals(Array.from({ length: 5 }, () => line), { chargesVat: true });

  it("quantité créditable = facturée − déjà créditée, jamais négative", () => {
    expect(creditableQty(5_000, 2_000)).toBe(3_000);
    expect(creditableQty(5_000, 5_000)).toBe(0);
    expect(() => creditableQty(5_000, 6_000)).toThrow();
  });

  it("5 avoirs d'une ligne à 3,00 € à 8,50 % : TVA 0,26 ×4 puis 0,24 (somme = 1,28 € facturés)", () => {
    expect(invoice.totalVatCents).toBe(128);
    let credited = { totalHtCents: 0, byRate: [] as { vatBp: number; baseCents: number; vatCents: number }[] };
    const vats: number[] = [];
    for (let i = 0; i < 5; i++) {
      const t = creditNoteTotals({ lines: [line], invoice, credited, creditsEverything: i === 4, chargesVat: true });
      vats.push(t.totalVatCents);
      credited = {
        totalHtCents: credited.totalHtCents + t.totalHtCents,
        byRate: [{ vatBp: 850, baseCents: (credited.byRate[0]?.baseCents ?? 0) + t.byRate[0]!.baseCents, vatCents: (credited.byRate[0]?.vatCents ?? 0) + t.byRate[0]!.vatCents }],
      };
    }
    expect(vats).toEqual([26, 26, 26, 26, 24]);
    expect(credited.byRate[0]).toEqual({ vatBp: 850, baseCents: 1500, vatCents: 128 });
  });

  it("un avoir partiel ne dépasse jamais le reste par taux (200 tirages)", () => {
    let seed = 7;
    const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31), seed % n);
    for (let k = 0; k < 200; k++) {
      const lines = Array.from({ length: 1 + rnd(5) }, () => ({ qtyMilli: 1_000 * (1 + rnd(9)), unitPriceCents: rnd(10_000), vatBp: [2000, 1000, 550, 850][rnd(4)]! }));
      const inv = documentTotals(lines, { chargesVat: true });
      const credited = { totalHtCents: 0, byRate: [] as { vatBp: number; baseCents: number; vatCents: number }[] };
      const part = lines.map((l) => ({ ...l, qtyMilli: 1_000 * (1 + rnd(l.qtyMilli / 1_000)) }));
      const t = creditNoteTotals({ lines: part, invoice: inv, credited, creditsEverything: false, chargesVat: true });
      for (const r of t.byRate) {
        const i = inv.byRate.find((x) => x.vatBp === r.vatBp)!;
        expect(r.baseCents).toBeLessThanOrEqual(i.baseCents);
        expect(r.vatCents).toBeLessThanOrEqual(i.vatCents);
      }
      expect(t.totalTtcCents).toBeLessThanOrEqual(inv.totalTtcCents);
    }
  });

  it("l'avoir qui solde tout tombe exactement sur le reste, même sans TVA", () => {
    const inv = documentTotals([{ qtyMilli: 1_333, unitPriceCents: 999, vatBp: 0 }], { chargesVat: false });
    const first = creditNoteTotals({ lines: [{ qtyMilli: 333, unitPriceCents: 999, vatBp: 0 }], invoice: inv, credited: { totalHtCents: 0, byRate: [] }, creditsEverything: false, chargesVat: false });
    const last = creditNoteTotals({ lines: [{ qtyMilli: 1_000, unitPriceCents: 999, vatBp: 0 }], invoice: inv, credited: first, creditsEverything: true, chargesVat: false });
    expect(first.totalHtCents + last.totalHtCents).toBe(inv.totalHtCents);
    expect(last.totalVatCents).toBe(0);
  });
});

describe("reste à payer et état", () => {
  const base = { totalTtcCents: 10_000, creditedTtcCents: 0, paidCents: 0, dueOn: "2026-12-31" };
  it("reste = TTC − avoirs − paiements", () => {
    expect(invoiceBalance({ totalTtcCents: 10_000, creditedTtcCents: 2_000, paidCents: 3_000 })).toBe(5_000);
  });
  it("états", () => {
    expect(invoiceState(base, "2026-12-14")).toBe("A_PAYER");
    expect(invoiceState(base, "2027-01-01")).toBe("EN_RETARD");
    expect(invoiceState({ ...base, paidCents: 10_000 }, "2027-01-01")).toBe("PAYEE");
    expect(invoiceState({ ...base, creditedTtcCents: 10_000 }, "2027-01-01")).toBe("ANNULEE_PAR_AVOIR");
    expect(invoiceState({ ...base, creditedTtcCents: 10_000, paidCents: 10_000 }, "2027-01-01")).toBe("A_REMBOURSER");
    expect(invoiceState({ ...base, paidCents: 4_000, creditedTtcCents: 6_000 }, "2027-01-01")).toBe("PAYEE");
  });
  it("facture de solde : « annulée » seulement si toutes ses lignes sont créditées (fullyCredited)", () => {
    // Solde à 0 € (acomptes = travaux) : réglé, pas annulé.
    expect(invoiceState({ totalTtcCents: 0, creditedTtcCents: 0, paidCents: 0, dueOn: "2026-12-31", fullyCredited: false }, "2026-12-14")).toBe("PAYEE");
    // Avoir partiel plafonné au net : rien à payer, mais pas annulée.
    expect(invoiceState({ ...base, creditedTtcCents: 10_000, fullyCredited: false }, "2027-01-01")).toBe("PAYEE");
    expect(invoiceState({ ...base, creditedTtcCents: 10_000, fullyCredited: true }, "2027-01-01")).toBe("ANNULEE_PAR_AVOIR");
    expect(invoiceState({ totalTtcCents: 0, creditedTtcCents: 0, paidCents: 0, dueOn: "2026-12-31", fullyCredited: true }, "2026-12-14")).toBe("ANNULEE_PAR_AVOIR");
  });
});

describe("identifiants", () => {
  it("numéro de TVA proposé à partir du SIREN", () => {
    expect(proposedVatNumber("404833048")).toBe("FR83404833048");
    expect(proposedVatNumber("732829320")).toMatch(/^FR\d{2}732829320$/);
    expect(() => proposedVatNumber("12345")).toThrow();
  });
  it("SIREN : 9 chiffres et clé de Luhn", () => {
    expect(sirenValid("732829320")).toBe(true);
    expect(sirenValid("404833048")).toBe(true);
    expect(sirenValid("732829321")).toBe(false);
    expect(sirenValid("73282932")).toBe(false);
    expect(sirenValid("73282932a")).toBe(false);
  });
});

describe("mentions choisies par le code", () => {
  const ctx: MentionContext = {
    issuedOn: "2026-12-14",
    territory: "FR_METRO",
    chargesVat: true,
    company: { isIndividual: false, isCommercialCompany: true, shareCapitalCents: 100_000, registration: "RCS Saint-Denis 812 345 678" },
    clientKind: "PROFESSIONNEL",
    hasGoods: true,
    settings: { latePenaltyText: "Pénalités de retard : trois fois le taux d'intérêt légal", discountText: "néant", vatOnDebits: false, approvedCenter: false },
    insurance: { insurerName: null, insurancePolicy: null, insuranceArea: null },
  };
  it("franchise selon la date d'émission", () => {
    expect(franchiseMention("2026-12-31", "FR_METRO")).toBe("TVA non applicable, article 293 B du CGI");
    expect(franchiseMention("2027-01-01", "FR_METRO")).toBe("TVA non applicable, article L. 233-3 du CIBS");
  });
  it("hors métropole : on garde 293 B (toléré jusqu'au 30/06/2028), L. 233-3 ne vise que la métropole", () => {
    expect(franchiseMention("2027-01-02", "REUNION")).toBe("TVA non applicable, article 293 B du CGI");
    expect(franchiseMention("2027-01-02", "MARTINIQUE")).toBe("TVA non applicable, article 293 B du CGI");
  });
  it("client professionnel : indemnité de 40 €, pas de garantie de conformité", () => {
    const m = invoiceMentions(ctx);
    expect(m.lateIndemnity).toMatch(/40 €/);
    expect(m.conformityGuarantee).toBeNull();
    expect(m.franchise).toBeNull();
    expect(m.discount).toBe("Escompte pour paiement anticipé : néant");
    expect(m.capital).toBe("Capital : 1 000,00 €");
  });
  it("particulier avec des fournitures : garantie 2 ans, pas d'indemnité ; franchise si pas de TVA", () => {
    const m = invoiceMentions({ ...ctx, clientKind: "PARTICULIER", chargesVat: false, issuedOn: "2027-01-02", company: { ...ctx.company, isIndividual: true, isCommercialCompany: false, shareCapitalCents: null } });
    expect(m.lateIndemnity).toBeNull();
    expect(m.conformityGuarantee).toMatch(/2 ans/);
    expect(m.franchise).toMatch(/L\. 233-3 du CIBS/);
    expect(m.capital).toBeNull();
    expect(m.individualTag).toBe("EI");
  });
  it("options : débits, centre de gestion, assurance", () => {
    const m = invoiceMentions({
      ...ctx,
      settings: { ...ctx.settings, vatOnDebits: true, approvedCenter: true },
      insurance: { insurerName: "MAAF", insurancePolicy: "123", insuranceArea: "France" },
    });
    expect(m.vatOnDebits).toBe("Option pour le paiement de la taxe d'après les débits");
    expect(m.approvedCenter).toMatch(/centre de gestion agréé/);
    expect(m.insurance).toMatch(/MAAF/);
  });
});
