import { describe, expect, it } from "vitest";
import type { FrozenInvoice } from "../invoices/frozen.js";
import { bpToPercent, buildEnInvoice, centsToDecimal, einvoiceRoute, explainValidation, outgoingInfo, outgoingLabel, paymentReportDue } from "./outgoing.js";

const base: FrozenInvoice = {
  kind: "FACTURE",
  number: "F-2026-0042",
  issuedOn: "2026-12-14",
  dueOn: "2027-01-13",
  operationDate: "2026-12-10",
  operationNature: "SERVICES",
  paymentDays: 30,
  purchaseOrder: "BC-77",
  site: null,
  note: null,
  quoteNumber: null,
  credited: null,
  company: { legalName: "Plomberie Hoarau", isIndividual: true, legalFormLabel: "Entreprise individuelle", addressLine1: "3 rue des Lilas", addressLine2: null, postalCode: "97400", city: "Saint-Denis", siret: "73282932000074", vatNumber: "FR44732829320" },
  client: { name: "Garage Payet", email: "c@ex.fr", phone: null, addressLine1: "1 chemin Vert", addressLine2: null, postalCode: "97410", city: "Saint-Pierre", kind: "PROFESSIONNEL", siren: "552100554" },
  lines: [
    { label: "Main d'œuvre", unit: "HEURE", qtyMilli: 1500, unitPriceCents: 5000, vatBp: 850, lineTotalCents: 7500, nature: "SERVICE" },
    { label: "Robinet", unit: "PIECE", qtyMilli: 2000, unitPriceCents: 2000, vatBp: 2000, lineTotalCents: 4000, nature: "BIEN" },
  ],
  chargesVat: true,
  byRate: [
    { vatBp: 850, baseCents: 7500, vatCents: 638 },
    { vatBp: 2000, baseCents: 4000, vatCents: 800 },
  ],
  totalHtCents: 11500,
  totalVatCents: 1438,
  totalTtcCents: 12938,
  mentions: {
    individualTag: "EI",
    capital: null,
    registration: null,
    franchise: null,
    latePenalty: "Pénalités de retard : 3 fois le taux d'intérêt légal",
    lateIndemnity: "Indemnité forfaitaire pour frais de recouvrement en cas de retard de paiement : 40 €",
    discount: "Escompte pour paiement anticipé : néant",
    conformityGuarantee: null,
    vatOnDebits: null,
    approvedCenter: null,
    insurance: null,
  },
  territory: "REUNION",
};
const addr = { seller: "732829320", buyer: "552100554" };
type En = Record<string, any>;
const build = (f: FrozenInvoice, number = f.number): En => buildEnInvoice(f, { number, addresses: addr }) as En;
const sumLines = (en: En) => en.lines.reduce((s: number, l: En) => s + Math.round(Number(l.net_amount) * 100), 0);

describe("conversions", () => {
  it("centimes → texte décimal, négatifs compris", () => {
    expect([0, 5, 100, 123456, -500].map(centsToDecimal)).toEqual(["0.00", "0.05", "1.00", "1234.56", "-5.00"]);
  });
  it("points de base → pourcentage", () => {
    expect([2000, 850, 210, 0].map(bpToPercent)).toEqual(["20.00", "8.50", "2.10", "0.00"]);
  });
});

describe("données officielles d'une facture", () => {
  it("facture à deux taux : totaux et ventilation recopiés au centime, lignes = total HT", () => {
    const en = build(base);
    expect(en.number).toBe("F-2026-0042");
    expect(en.type_code).toBe(380);
    expect(en.issue_date).toBe("2026-12-14");
    expect(en.payment_due_date).toBe("2027-01-13");
    expect(en.currency_code).toBe("EUR");
    expect(en.process_control.specification_identifier).toBe("urn:cen.eu:en16931:2017");
    expect(en.purchase_order_reference).toBe("BC-77");
    expect(en.totals).toMatchObject({ sum_invoice_lines_amount: "115.00", total_without_vat: "115.00", total_vat_amount: { value: "14.38" }, total_with_vat: "129.38", amount_due_for_payment: "129.38" });
    expect(en.vat_break_down).toEqual([
      { vat_category_code: "S", vat_category_rate: "8.50", vat_category_taxable_amount: "75.00", vat_category_tax_amount: "6.38" },
      { vat_category_code: "S", vat_category_rate: "20.00", vat_category_taxable_amount: "40.00", vat_category_tax_amount: "8.00" },
    ]);
    expect(sumLines(en)).toBe(11500);
    expect(en.lines[0]).toMatchObject({ identifier: "1", invoiced_quantity: "1.5", invoiced_quantity_code: "HUR", net_amount: "75.00", price_details: { item_net_price: "50.00" }, item_information: { name: "Main d'œuvre" } });
    expect(en.lines[0].vat_information).toEqual({ invoiced_item_vat_category_code: "S", invoiced_item_vat_rate: "8.50" });
    expect(en.seller).toMatchObject({ name: "Plomberie Hoarau", electronic_address: { scheme: "0225", value: "732829320" }, legal_registration_identifier: { scheme: "0002", value: "732829320" }, vat_identifier: "FR44732829320" });
    expect(en.seller.postal_address).toMatchObject({ address_line1: "3 rue des Lilas", post_code: "97400", city: "Saint-Denis", country_code: "FR" });
    expect(en.buyer).toMatchObject({ name: "Garage Payet", electronic_address: { scheme: "0225", value: "552100554" }, legal_registration_identifier: { scheme: "0002", value: "552100554" } });
    expect(en.deliver_to_address).toEqual({ country_code: "FR" });
    // Mentions obligatoires françaises (pénalités, indemnité, escompte).
    expect(en.notes).toEqual(
      expect.arrayContaining([
        { subject_code: "PMD", note: base.mentions.latePenalty },
        { subject_code: "PMT", note: base.mentions.lateIndemnity },
        { subject_code: "AAB", note: base.mentions.discount },
      ]),
    );
  });

  it("le SIREN du client vient de la copie figée, jamais d'ailleurs", () => {
    const en = build({ ...base, client: { ...base.client, siren: "552100554" } });
    expect(en.buyer.legal_registration_identifier.value).toBe("552100554");
  });

  it("franchise : catégorie E, mention et code d'exonération, SIREN en identifiant fiscal", () => {
    const f: FrozenInvoice = {
      ...base,
      chargesVat: false,
      company: { ...base.company, vatNumber: null },
      lines: base.lines.map((l) => ({ ...l, vatBp: 0 })),
      // Forme réelle de la copie figée en franchise : aucun groupe de TVA (documentTotals avec chargesVat false).
      byRate: [],
      totalHtCents: 11500,
      totalVatCents: 0,
      totalTtcCents: 11500,
      mentions: { ...base.mentions, franchise: "TVA non applicable, article L. 233-3 du CIBS" },
    };
    const en = build(f);
    expect(en.vat_break_down).toEqual([
      { vat_category_code: "E", vat_category_rate: "0.00", vat_category_taxable_amount: "115.00", vat_category_tax_amount: "0.00", vat_exemption_reason: "TVA non applicable, article L. 233-3 du CIBS", vat_exemption_reason_code: "VATEX-FR-FRANCHISE" },
    ]);
    expect(en.lines.every((l: En) => l.vat_information.invoiced_item_vat_category_code === "E")).toBe(true);
    expect(en.seller.vat_identifier).toBeUndefined();
    expect(en.seller.tax_registration_identifier).toBe("732829320");
  });

  it("franchise, solde avec acompte : un seul groupe E, lignes = total HT net", () => {
    const f: FrozenInvoice = {
      ...base,
      chargesVat: false,
      company: { ...base.company, vatNumber: null },
      lines: base.lines.map((l) => ({ ...l, vatBp: 0 })),
      byRate: [],
      totalHtCents: 6000,
      totalVatCents: 0,
      totalTtcCents: 6000,
      deductions: [{ number: "F-2026-0040", issuedOn: "2026-11-02", totalHtCents: 5500, totalVatCents: 0, totalTtcCents: 5500 }],
      works: { byRate: [], totalHtCents: 11500, totalVatCents: 0, totalTtcCents: 11500 },
      mentions: { ...base.mentions, franchise: "TVA non applicable, article L. 233-3 du CIBS" },
    };
    const en = build(f);
    expect(sumLines(en)).toBe(6000);
    expect(en.vat_break_down).toHaveLength(1);
    expect(en.vat_break_down[0]).toMatchObject({ vat_category_code: "E", vat_category_taxable_amount: "60.00", vat_category_tax_amount: "0.00" });
  });

  it("avoir : type 381, montants positifs, facture d'origine en référence", () => {
    const en = build({ ...base, kind: "AVOIR", number: "A-2026-0003", credited: { number: "F-2026-0042", issuedOn: "2026-12-14" } });
    expect(en.type_code).toBe(381);
    expect(en.preceding_invoice_references).toEqual([{ reference: "F-2026-0042", issue_date: "2026-12-14" }]);
    expect(Number(en.totals.total_with_vat)).toBeGreaterThan(0);
    expect(en.lines.every((l: En) => Number(l.net_amount) >= 0)).toBe(true);
  });

  it("acompte : type 386", () => {
    expect(build({ ...base, kind: "ACOMPTE" }).type_code).toBe(386);
  });

  it("solde : une ligne négative par taux pour les acomptes déduits, lignes = total HT net, TVA nette", () => {
    const f: FrozenInvoice = {
      ...base,
      // Travaux 75,00 € (8,5 %) + 40,00 € (20 %) ; acompte déduit 30,00 € + 16,00 € HT.
      byRate: [
        { vatBp: 850, baseCents: 4500, vatCents: 383 },
        { vatBp: 2000, baseCents: 2400, vatCents: 480 },
      ],
      totalHtCents: 6900,
      totalVatCents: 863,
      totalTtcCents: 7763,
      deductions: [{ number: "F-2026-0040", issuedOn: "2026-11-02", totalHtCents: 4600, totalVatCents: 575, totalTtcCents: 5175 }],
      works: { byRate: base.byRate, totalHtCents: 11500, totalVatCents: 1438, totalTtcCents: 12938 },
    };
    const en = build(f);
    expect(sumLines(en)).toBe(6900);
    const neg = en.lines.filter((l: En) => Number(l.net_amount) < 0);
    expect(neg).toHaveLength(2);
    expect(neg[0]).toMatchObject({ invoiced_quantity: "-1", net_amount: "-30.00", price_details: { item_net_price: "30.00" }, vat_information: { invoiced_item_vat_category_code: "S", invoiced_item_vat_rate: "8.50" } });
    expect(neg[0].item_information.name).toContain("F-2026-0040");
    expect(en.totals).toMatchObject({ total_without_vat: "69.00", total_vat_amount: { value: "8.63" }, total_with_vat: "77.63", amount_due_for_payment: "77.63" });
    expect(en.preceding_invoice_references).toEqual([{ reference: "F-2026-0040", issue_date: "2026-11-02" }]);
  });

  it("avoir d'un solde : la part déjà réglée par les acomptes ne fait pas déborder les lignes", () => {
    const f: FrozenInvoice = {
      ...base,
      kind: "AVOIR",
      number: "A-2026-0004",
      credited: { number: "F-2026-0041", issuedOn: "2026-12-01" },
      byRate: [{ vatBp: 850, baseCents: 4500, vatCents: 383 }, { vatBp: 2000, baseCents: 2400, vatCents: 480 }],
      totalHtCents: 6900,
      totalVatCents: 863,
      totalTtcCents: 7763,
      coveredByDeposits: { totalHtCents: 4600, totalVatCents: 575, totalTtcCents: 5175 },
    };
    expect(sumLines(build(f))).toBe(6900);
  });

  it("numéro provisoire pour la vérification à blanc", () => {
    expect(build(base, "PROVISOIRE").number).toBe("PROVISOIRE");
  });
});

describe("routage", () => {
  const ok = { connection: "ACTIF" as const, clientKind: "PROFESSIONNEL" as const, clientSiren: "552100554", directoryActive: true };
  it("client pro inscrit, entreprise branchée → plateforme", () => expect(einvoiceRoute(ok)).toBe("PLATEFORME"));
  it("particulier, sans SIREN, non inscrit, pas branchée → email", () => {
    expect(einvoiceRoute({ ...ok, clientKind: "PARTICULIER" })).toBe("EMAIL");
    expect(einvoiceRoute({ ...ok, clientSiren: null })).toBe("EMAIL");
    expect(einvoiceRoute({ ...ok, directoryActive: false })).toBe("EMAIL");
    expect(einvoiceRoute({ ...ok, connection: null })).toBe("EMAIL");
    expect(einvoiceRoute({ ...ok, connection: "A_RECONNECTER" })).toBe("EMAIL");
  });
  it("annuaire en panne → à vérifier", () => expect(einvoiceRoute({ ...ok, directoryActive: null })).toBe("A_VERIFIER"));
});

describe("étiquette d'une facture envoyée", () => {
  it("d'après l'état du dépôt", () => {
    expect(outgoingLabel(null, [])).toBeNull();
    expect(outgoingLabel("EN_ATTENTE", [])).toBe("EN_COURS");
    expect(outgoingLabel("INCERTAIN", [])).toBe("A_VERIFIER");
    expect(outgoingLabel("PAS_ENVOYEE", [])).toBe("PAS_ENVOYEE");
    expect(outgoingLabel("ANNULE", [])).toBe("PAS_ENVOYEE");
    expect(outgoingLabel("DEPOSEE", ["api:uploaded"])).toBe("DEPOSEE");
  });
  it("d'après les statuts lus, rejet puis refus d'abord", () => {
    expect(outgoingLabel("DEPOSEE", ["api:sent", "fr:202"])).toBe("RECUE");
    expect(outgoingLabel("DEPOSEE", ["fr:202", "fr:205"])).toBe("APPROUVEE");
    expect(outgoingLabel("DEPOSEE", ["fr:205", "fr:210"])).toBe("REFUSEE");
    expect(outgoingLabel("DEPOSEE", ["fr:205", "fr:213"])).toBe("REJETEE");
    expect(outgoingLabel("DEPOSEE", ["api:sent", "api:invalid"])).toBe("REJETEE");
    expect(outgoingLabel("DEPOSEE", ["fr:501"])).toBe("REJETEE");
  });
});

describe("« Encaissée » due", () => {
  const d = { kind: "FACTURE" as const, natures: ["SERVICE" as const], vatOnDebits: false, deposited: true };
  it("prestation déposée → oui", () => expect(paymentReportDue(d)).toBe(true));
  it("biens seuls, TVA sur les débits, avoir, non déposée → non", () => {
    expect(paymentReportDue({ ...d, natures: ["BIEN"] })).toBe(false);
    expect(paymentReportDue({ ...d, vatOnDebits: true })).toBe(false);
    expect(paymentReportDue({ ...d, kind: "AVOIR" })).toBe(false);
    expect(paymentReportDue({ ...d, deposited: false })).toBe(false);
  });
  it("acompte, même de biens → oui", () => expect(paymentReportDue({ ...d, kind: "ACOMPTE", natures: ["BIEN"] })).toBe(true));
});

describe("raisons en phrases simples", () => {
  it("motifs connus et inconnus, jamais le texte brut", () => {
    const r = explainValidation(["[BR-FR-10] SIREN of buyer is invalid", "[BR-CO-15] Invoice total amount with VAT = ...", "[XYZ] something odd"]);
    expect(r).toEqual(["Le numéro SIREN du client n'est pas reconnu.", "Les totaux de la facture ne tombent pas juste.", "Une information obligatoire manque ou est mal écrite."]);
    // Appelée seulement sur un refus : sans message, la phrase générique.
    expect(explainValidation([])).toEqual(["Une information obligatoire manque ou est mal écrite."]);
    expect(explainValidation(["a", "b"])).toEqual(["Une information obligatoire manque ou est mal écrite."]);
  });
});

describe("envoi par la plateforme : ce que voit le dirigeant", () => {
  it("refus du client : motif connu en clair, note gardée ; motif inconnu → phrase générale", () => {
    expect(outgoingInfo({ state: "DEPOSEE", failure: null, codes: ["fr:202", "fr:210"], lastReason: { code: "fr:210", reasonCode: "TX_TVA_ERR", note: "10 % pas 20 %" } })).toEqual({
      label: "REFUSEE",
      reason: "Le client dit : le taux de TVA est faux.",
      note: "10 % pas 20 %",
      canSend: false,
      paymentReported: false,
    });
    expect(outgoingInfo({ state: "DEPOSEE", failure: null, codes: ["fr:210"], lastReason: { code: "fr:210", reasonCode: "CMD_ERR", note: null } })).toMatchObject({ reason: "Le client a refusé la facture." });
  });
  it("rejet de la plateforme ; pas envoyée avec sa raison et l'envoi à la main ; en cours ; jamais envoyée → null", () => {
    expect(outgoingInfo({ state: "DEPOSEE", failure: null, codes: ["fr:213"], lastReason: { code: "fr:213", reasonCode: null, note: null } })).toEqual({ label: "REJETEE", reason: "La plateforme a rejeté la facture.", note: null, canSend: false, paymentReported: false });
    expect(outgoingInfo({ state: "PAS_ENVOYEE", failure: "La plateforme n'a pas répondu.", codes: [], lastReason: null })).toEqual({ label: "PAS_ENVOYEE", reason: "La plateforme n'a pas répondu.", note: null, canSend: true, paymentReported: false });
    expect(outgoingInfo({ state: "EN_ATTENTE", failure: null, codes: [], lastReason: null })).toEqual({ label: "EN_COURS", reason: null, note: null, canSend: false, paymentReported: false });
    expect(outgoingInfo(null)).toBeNull();
    // Dépôt en train de partir (réclamé il y a moins de 2 minutes) : « Envoi en cours », pas « à vérifier ».
    expect(outgoingInfo({ state: "INCERTAIN", failure: null, codes: [], lastReason: null, inFlight: true })).toMatchObject({ label: "EN_COURS" });
    expect(outgoingInfo({ state: "INCERTAIN", failure: null, codes: [], lastReason: null, inFlight: false })).toMatchObject({ label: "A_VERIFIER" });
    expect(outgoingInfo({ state: "DEPOSEE", failure: null, codes: ["fr:202"], lastReason: null, paymentReported: true })).toMatchObject({ label: "RECUE", paymentReported: true });
  });
});
