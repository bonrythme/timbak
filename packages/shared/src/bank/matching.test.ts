import { describe, expect, it } from "vitest";
import { invoiceNumberKeys, proposeMatch, type MatchContext } from "./matching.js";

const inv = (over: Partial<MatchContext["openInvoices"][number]> = {}) => ({
  id: "i42",
  number: "F-2026-0042",
  clientName: "M. Hoarau",
  restCents: 45_000,
  issuedOn: "2026-03-01",
  ...over,
});
const ctx = (over: Partial<MatchContext> = {}): MatchContext => ({
  openInvoices: [inv(), inv({ id: "i39", number: "F-2026-0039", clientName: "SARL Bois Doux", restCents: 120_000 }), inv({ id: "i40", number: "F-2026-0040", clientName: "Mme Payet", restCents: 30_000 })],
  unlinkedPayments: [],
  unpaidUrssaf: [],
  micro: false,
  franchise: false,
  ...over,
});
const line = (label: string, amountCents: number, operationOn = "2026-03-12") => ({ label, amountCents, operationOn });

describe("numéro de facture dans un libellé", () => {
  it("F-2026-0042, F2026-42, F 2026 0042 : même facture ; FACTURE seul ne compte pas", () => {
    expect(invoiceNumberKeys("VIR M HOAREAU FACTURE F-2026-0042")).toEqual(["2026-42"]);
    expect(invoiceNumberKeys("VIR HOAREAU F2026-42")).toEqual(["2026-42"]);
    expect(invoiceNumberKeys("VIR PAYET f 2026 0040 ET F-2026-0039")).toEqual(["2026-40", "2026-39"]);
    expect(invoiceNumberKeys("VIR FACTURE MARS")).toEqual([]);
    expect(invoiceNumberKeys("REF2026-42")).toEqual([]);
  });
});

describe("propositions pour une entrée d'argent, dans l'ordre de priorité", () => {
  it("1. paiement déjà noté à la main, même montant, à 10 jours près : relier (jamais un 2e paiement)", () => {
    const c = ctx({ unlinkedPayments: [{ id: "p1", invoiceId: "i39", invoiceNumber: "F-2026-0039", paidOn: "2026-03-13", amountCents: 120_000 }] });
    expect(proposeMatch(line("VIR SARL BOIS DOUX", 120_000, "2026-03-14"), c)).toEqual({ kind: "PAIEMENT_RELIE", paymentId: "p1", invoiceId: "i39", invoiceNumber: "F-2026-0039", paidOn: "2026-03-13" });
    // 11 jours d'écart : pas relié, on retombe sur la facture.
    expect(proposeMatch(line("VIR SARL BOIS DOUX", 120_000, "2026-03-25"), c)).toMatchObject({ kind: "PAIEMENT_CREE", invoiceId: "i39" });
    // Montant différent : pas relié.
    expect(proposeMatch(line("VIR SARL BOIS DOUX", 119_999, "2026-03-14"), c)).toMatchObject({ kind: "PAIEMENT_CREE" });
  });

  it("deux paiements manuels possibles : celui dont le numéro est dans le libellé, sinon le plus proche en date", () => {
    const c = ctx({
      unlinkedPayments: [
        { id: "pa", invoiceId: "i40", invoiceNumber: "F-2026-0040", paidOn: "2026-03-11", amountCents: 30_000 },
        { id: "pb", invoiceId: "i41", invoiceNumber: "F-2026-0041", paidOn: "2026-03-05", amountCents: 30_000 },
      ],
    });
    expect(proposeMatch(line("VIR F-2026-0041", 30_000), c)).toMatchObject({ paymentId: "pb" });
    expect(proposeMatch(line("VIR", 30_000), c)).toMatchObject({ paymentId: "pa" });
  });

  it("2a. numéro de facture dans le libellé, avant le montant", () => {
    expect(proposeMatch(line("VIR M HOAREAU FACTURE F-2026-0042", 30_000), ctx())).toEqual({
      kind: "PAIEMENT_CREE",
      reason: "NUMERO",
      invoiceId: "i42",
      invoiceNumber: "F-2026-0042",
      clientName: "M. Hoarau",
      restCents: 45_000,
      amountCents: 30_000,
    });
  });

  it("2b. montant égal au reste à payer, avant le client", () => {
    expect(proposeMatch(line("VIR HOAREAU", 30_000), ctx())).toMatchObject({ reason: "MONTANT", invoiceId: "i40" });
  });

  it("2c. nom du client dans le libellé (sans accents ni casse)", () => {
    expect(proposeMatch(line("VIR SEPA SARL BOIS DOUX REF 88", 50_000), ctx())).toMatchObject({ reason: "CLIENT", invoiceId: "i39", amountCents: 50_000 });
    expect(proposeMatch(line("VIR MME PAYÉT", 10_000), ctx())).toMatchObject({ reason: "CLIENT", invoiceId: "i40" });
  });

  it("virement supérieur au reste : paiement plafonné au reste", () => {
    expect(proposeMatch(line("VIR F-2026-0042", 50_000), ctx())).toMatchObject({ invoiceId: "i42", amountCents: 45_000, restCents: 45_000 });
  });

  it("numéro d'une facture inconnue ou soldée : on passe aux règles suivantes", () => {
    expect(proposeMatch(line("VIR F-2026-0099", 30_000), ctx())).toMatchObject({ reason: "MONTANT", invoiceId: "i40" });
  });

  it("aucune facture : recette sans facture pour un micro en franchise, sinon rien", () => {
    expect(proposeMatch(line("VIR INCONNU", 7_000), ctx({ micro: true, franchise: true }))).toEqual({ kind: "RECETTE_SANS_FACTURE" });
    expect(proposeMatch(line("VIR INCONNU", 7_000), ctx({ micro: true, franchise: false }))).toBeNull();
    expect(proposeMatch(line("VIR INCONNU", 7_000), ctx())).toBeNull();
  });
});

describe("propositions pour une sortie d'argent", () => {
  const unpaidUrssaf = [
    { declarationId: "d1", start: "2026-01-01", end: "2026-01-31", totalCents: 58_040 },
    { declarationId: "d2", start: "2026-02-01", end: "2026-02-28", totalCents: 61_220 },
  ];
  it("URSSAF (micro) : la période déclarée non payée dont le total à l'euro est égal ; sinon à choisir", () => {
    const c = ctx({ micro: true, unpaidUrssaf });
    expect(proposeMatch(line("PRLV SEPA URSSAF REUNION", -61_200, "2026-03-15"), c)).toEqual({ kind: "URSSAF", declarationId: "d2", start: "2026-02-01", end: "2026-02-28" });
    expect(proposeMatch(line("PRLV URSSAF", -10_000), c)).toEqual({ kind: "URSSAF", declarationId: null, start: null, end: null });
    expect(proposeMatch(line("PRLV URSSAF", -61_200), ctx())).toBeNull();
  });

  it("TVA (entreprise qui facture la TVA) : DGFIP, IMPOT ou TVA, payée jusqu'à la fin du mois précédent", () => {
    expect(proposeMatch(line("PRLV DGFIP TVA", -31_000, "2026-03-20"), ctx())).toEqual({ kind: "TVA", paidUntil: "2026-02-28" });
    expect(proposeMatch(line("PRELEVEMENT IMPÔTS PRO", -31_000, "2026-01-10"), ctx())).toEqual({ kind: "TVA", paidUntil: "2025-12-31" });
    expect(proposeMatch(line("PRLV DGFIP", -31_000), ctx({ franchise: true }))).toBeNull();
    expect(proposeMatch(line("CB STATION TVAL", -31_000), ctx())).toBeNull();
  });

  it("aucune proposition pour une sortie quelconque (pas de comptabilité en V1)", () => {
    expect(proposeMatch(line("CB GARAGE DU PORT", -71_922), ctx({ micro: true, unpaidUrssaf }))).toBeNull();
    expect(proposeMatch(line("VIR F-2026-0042", -45_000), ctx())).toBeNull();
  });
});
