import { describe, expect, it } from "vitest";
import { PDFDocument } from "@cantoo/pdf-lib";
import { invoiceMentions, type FrozenInvoice } from "@timbak/shared";
import { buildInvoicePdf } from "./invoice-pdf.js";
import { pdfTexts } from "./pdf-text.test-helper.js";

const mentionsPro = invoiceMentions({
  issuedOn: "2026-12-14",
  territory: "REUNION",
  chargesVat: true,
  company: { isIndividual: false, isCommercialCompany: true, shareCapitalCents: 500_000, registration: "RCS Saint-Denis 812 345 678" },
  clientKind: "PROFESSIONNEL",
  hasGoods: true,
  settings: { latePenaltyText: "Pénalités de retard : trois fois le taux d'intérêt légal", discountText: "néant", vatOnDebits: false, approvedCenter: false },
  insurance: { insurerName: null, insurancePolicy: null, insuranceArea: null },
});

const pro: FrozenInvoice = {
  kind: "FACTURE",
  number: "F-2026-0001",
  issuedOn: "2026-12-14",
  dueOn: "2027-01-13",
  operationDate: "2026-12-12",
  operationNature: "BIENS_ET_SERVICES",
  paymentDays: 30,
  purchaseOrder: "BC-778",
  site: "12 chemin des Barreaux, Saint-Paul",
  note: null,
  quoteNumber: "D-2026-0003",
  credited: null,
  company: {
    legalName: "PLOMBERIE DU LAGON",
    isIndividual: false,
    legalFormLabel: "SARL",
    addressLine1: "12 RUE DES LILAS",
    addressLine2: null,
    postalCode: "97400",
    city: "SAINT-DENIS",
    siret: "73282932000074",
    vatNumber: "FR83732829320",
  },
  client: { name: "Garage Rivière", email: "contact@riviere.re", phone: null, addressLine1: "3 rue du Port", addressLine2: null, postalCode: "97420", city: "Le Port", kind: "PROFESSIONNEL", siren: "404833048" },
  lines: [
    { label: "Radiateur 1500 W", unit: "PIECE", qtyMilli: 2_000, unitPriceCents: 18_900, vatBp: 850, lineTotalCents: 37_800, nature: "BIEN" },
    { label: "Pose radiateur", unit: "HEURE", qtyMilli: 3_000, unitPriceCents: 4_500, vatBp: 850, lineTotalCents: 13_500, nature: "SERVICE" },
  ],
  chargesVat: true,
  byRate: [{ vatBp: 850, baseCents: 51_300, vatCents: 4_361 }],
  totalHtCents: 51_300,
  totalVatCents: 4_361,
  totalTtcCents: 55_661,
  mentions: mentionsPro,
  territory: "REUNION",
};

const individual: FrozenInvoice = {
  ...pro,
  company: { ...pro.company, isIndividual: true, legalFormLabel: "Entrepreneur individuel", vatNumber: null },
  client: { ...pro.client, name: "Mme Payet", kind: "PARTICULIER", siren: null },
  chargesVat: false,
  byRate: [],
  totalVatCents: 0,
  totalTtcCents: 51_300,
  lines: pro.lines.map((l) => ({ ...l, vatBp: 0 })),
  mentions: invoiceMentions({
    issuedOn: "2026-12-14",
    territory: "FR_METRO",
    chargesVat: false,
    company: { isIndividual: true, isCommercialCompany: false, shareCapitalCents: null, registration: null },
    clientKind: "PARTICULIER",
    hasGoods: true,
    settings: { latePenaltyText: "Pénalités de retard : trois fois le taux d'intérêt légal", discountText: "néant", vatOnDebits: false, approvedCenter: false },
    insurance: { insurerName: "Mutuelle Pro", insurancePolicy: "123-ABC", insuranceArea: "France" },
  }),
};

const text = async (f: FrozenInvoice) => pdfTexts(await buildInvoicePdf(f)).join("\n");

describe("buildInvoicePdf", () => {
  it("facture d'une société à un professionnel : toutes les mentions", async () => {
    const pdf = await buildInvoicePdf(pro);
    expect(Buffer.from(pdf.slice(0, 5)).toString()).toBe("%PDF-");
    const t = pdfTexts(pdf).join("\n");
    for (const s of [
      "FACTURE",
      "Facture n° F-2026-0001",
      "14/12/2026",
      "12/12/2026",
      "13/01/2027",
      "PLOMBERIE DU LAGON",
      "SARL",
      "Capital : 5 000,00 €",
      "RCS Saint-Denis 812 345 678",
      "FR83732829320",
      "Garage Rivière",
      "SIREN 404 833 048",
      "BC-778",
      "D-2026-0003",
      "Biens et services",
      "Radiateur 1500 W",
      "TVA 8,50 %",
      "Total TTC",
      "556,61 €",
      "Net à payer",
      "40 €",
      "Escompte pour paiement anticipé : néant",
      "Pénalités de retard : trois fois le taux d'intérêt légal",
      "Page 1/1",
    ])
      expect(t).toContain(s);
    expect(t).not.toContain("Garantie légale");
    expect(t).not.toContain(" EI");
  });

  it("entrepreneur individuel à un particulier : « EI », pas de 40 €, garantie de 2 ans, franchise", async () => {
    const t = await text(individual);
    expect(t).toContain("PLOMBERIE DU LAGON EI");
    expect(t).not.toContain("40 €");
    expect(t).toContain("Garantie légale de conformité : 2 ans");
    expect(t).toContain("TVA non applicable, article 293 B du CGI");
    expect(t).toContain("Mutuelle Pro");
    expect(t).not.toContain("TVA 8,50 %");
  });

  it("avoir : numéro A-, renvoi à la facture d'origine, montants négatifs, motif", async () => {
    const t = await text({ ...pro, kind: "AVOIR", number: "A-2026-0001", credited: { number: "F-2026-0001", issuedOn: "2026-12-14" }, note: "Erreur de quantité" });
    expect(t).toContain("AVOIR");
    expect(t).toContain("Avoir n° A-2026-0001");
    expect(t).toContain("Se rapporte à la facture F-2026-0001 du 14/12/2026");
    expect(t).toContain("-556,61 €");
    expect(t).toContain("-378,00 €");
    expect(t).toContain("Motif : Erreur de quantité");
    expect(t).not.toContain("Net à payer");
  });

  it("facture d'acompte : titre, devis, une ligne par taux, net à payer", async () => {
    const t = await text({
      ...pro,
      kind: "ACOMPTE",
      number: "F-2026-0002",
      lines: [{ label: "Acompte de 30 % sur le devis D-2026-0003", unit: "FORFAIT", qtyMilli: 1000, unitPriceCents: 15_390, vatBp: 850, lineTotalCents: 15_390, nature: "SERVICE" }],
      byRate: [{ vatBp: 850, baseCents: 15_390, vatCents: 1308 }],
      totalHtCents: 15_390,
      totalVatCents: 1308,
      totalTtcCents: 16_698,
    });
    for (const s of ["FACTURE D'ACOMPTE", "Facture d'acompte n° F-2026-0002", "Devis : D-2026-0003", "Acompte de 30 % sur le devis D-2026-0003", "166,98 €", "Net à payer", "À payer avant le : 13/01/2027"]) expect(t).toContain(s);
  });

  const solde: FrozenInvoice = {
    ...pro,
    deductions: [{ number: "F-2026-0002", issuedOn: "2026-12-01", totalHtCents: 15_390, totalVatCents: 1308, totalTtcCents: 16_698 }],
    works: { byRate: pro.byRate, totalHtCents: 51_300, totalVatCents: 4361, totalTtcCents: 55_661 },
    byRate: [{ vatBp: 850, baseCents: 35_910, vatCents: 3053 }],
    totalHtCents: 35_910,
    totalVatCents: 3053,
    totalTtcCents: 38_963,
  };

  it("facture de solde : travaux, tableau des acomptes déduits, reste à payer", async () => {
    const t = await text(solde);
    for (const s of [
      "FACTURE DE SOLDE",
      "Facture de solde n° F-2026-0001",
      "Total TTC des travaux",
      "556,61 €",
      "Acomptes déduits",
      "F-2026-0002",
      "01/12/2026",
      "153,90 €",
      "13,08 €",
      "-166,98 €",
      "Reste à payer HT",
      "359,10 €",
      "TVA 8,50 % sur 359,10 €",
      "30,53 €",
      "Reste à payer TTC",
      "389,63 €",
    ])
      expect(t).toContain(s);
    expect(t).not.toContain("Net à payer");
    expect(Buffer.from(await buildInvoicePdf(solde)).equals(Buffer.from(await buildInvoicePdf(solde)))).toBe(true);
  });

  it("avoir d'une facture de solde : montants nets, part déjà réglée par les acomptes rappelée", async () => {
    const { deductions: _d, works: _w, ...net } = solde;
    const t = await text({
      ...net,
      kind: "AVOIR",
      number: "A-2026-0002",
      credited: { number: "F-2026-0001", issuedOn: "2026-12-14" },
      coveredByDeposits: { totalHtCents: 15_390, totalVatCents: 1308, totalTtcCents: 16_698 },
    });
    expect(t).toContain("Se rapporte à la facture F-2026-0001 du 14/12/2026");
    expect(t).toContain("-389,63 €");
    expect(t).toContain("Part déjà réglée par les acomptes, non remboursée par cet avoir : 166,98 € TTC");
  });

  it("120 lignes : plusieurs pages numérotées, en-tête du tableau répété", async () => {
    const many = { ...pro, lines: Array.from({ length: 120 }, (_, i) => ({ ...pro.lines[0]!, label: `Ligne ${i + 1}` })) };
    const pdf = await buildInvoicePdf(many);
    const doc = await PDFDocument.load(pdf);
    const n = doc.getPageCount();
    expect(n).toBeGreaterThanOrEqual(3);
    const t = pdfTexts(pdf);
    expect(t).toContain(`Page 1/${n}`);
    expect(t).toContain(`Page ${n}/${n}`);
    expect(t.filter((s) => s === "Désignation").length).toBeGreaterThanOrEqual(n - 1);
    expect(t).toContain("Ligne 120");
  });

  it("reproductible : même facture, mêmes octets", async () => {
    expect(Buffer.from(await buildInvoicePdf(pro)).equals(Buffer.from(await buildInvoicePdf(pro)))).toBe(true);
  });
});
