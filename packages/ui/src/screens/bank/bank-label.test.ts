import { describe, expect, it } from "vitest";
import { availableRows, importButtonLabel, markText, matchedText, proposalAction, proposalText, skippedSummary, urssafDetail, vatDetail } from "./bank-label.js";

const FORBIDDEN = /OCR|Factur-X|OFX\b(?! ou)|DSP2|BIC|RLS|EBE|BFR|SIG/;

describe("libellés de « Ma banque »", () => {
  it("proposition et bouton principal, par sorte", () => {
    expect(proposalText({ kind: "PAIEMENT_CREE", reason: "NUMERO", invoiceId: "i", invoiceNumber: "F-2026-0042", clientName: "M. Hoarau", restCents: 45_000, amountCents: 45_000 })).toBe("Facture F-2026-0042 · M. Hoarau · reste 450,00 €");
    expect(proposalAction({ kind: "PAIEMENT_CREE", reason: "NUMERO", invoiceId: "i", invoiceNumber: "F-2026-0042", clientName: "M. Hoarau", restCents: 45_000, amountCents: 45_000 })).toBe("Noter le paiement");
    expect(proposalText({ kind: "PAIEMENT_RELIE", paymentId: "p", invoiceId: "i", invoiceNumber: "F-2026-0039", paidOn: "2026-03-13" })).toBe("Déjà noté à la main le 13/03/2026 (F-2026-0039)");
    expect(proposalAction({ kind: "PAIEMENT_RELIE", paymentId: "p", invoiceId: "i", invoiceNumber: "F-2026-0039", paidOn: "2026-03-13" })).toBe("Relier");
    expect(proposalText({ kind: "URSSAF", declarationId: "d", start: "2026-02-01", end: "2026-02-28" })).toBe("Cotisations de février 2026");
    expect(proposalText({ kind: "URSSAF", declarationId: null, start: null, end: null })).toBe("Cotisations URSSAF : choisissez la période");
    expect(proposalAction({ kind: "URSSAF", declarationId: "d", start: "2026-02-01", end: "2026-02-28" })).toBe("C'est payé");
    expect(proposalText({ kind: "TVA", paidUntil: "2026-02-28" })).toBe("TVA payée jusqu'au 28/02/2026");
    expect(proposalText({ kind: "RECETTE_SANS_FACTURE" })).toBe("Aucune facture ne correspond");
    expect(proposalAction({ kind: "RECETTE_SANS_FACTURE" })).toBe("Ajouter comme recette sans facture");
  });

  it("disponible : « environ » si une période est estimée, « au plus » pour la TVA", () => {
    const rows = availableRows({
      available: { bankCents: 423_118, asOf: "2026-03-31", urssafCents: 84_500, vatCents: 31_000, availableCents: 307_618, stale: false },
      urssaf: { cents: 84_500, declaredCents: 61_200, estimatedCents: 23_300, rateMissing: false, periods: [] },
      vat: { cents: 31_000, paidUntil: "2026-02-28" },
      marks: [],
      toMatchCount: 0,
    });
    expect(rows.map((r) => [r.label, r.amount])).toEqual([
      ["En banque (relevé du 31/03/2026)", "4 231,18 €"],
      ["Cotisations URSSAF à payer (environ)", "− 845,00 €"],
      ["TVA à reverser (au plus)", "− 310,00 €"],
      ["Disponible", "3 076,18 €"],
    ]);
    const exact = availableRows({
      available: { bankCents: 10_000, asOf: "2026-03-31", urssafCents: 1_000, vatCents: null, availableCents: 9_000, stale: true },
      urssaf: { cents: 1_000, declaredCents: 1_000, estimatedCents: 0, rateMissing: false, periods: [] },
      vat: null,
      marks: [],
      toMatchCount: 0,
    });
    expect(exact.map((r) => r.label)).toEqual(["En banque (relevé du 31/03/2026)", "Cotisations URSSAF à payer", "Disponible"]);
  });

  it("détails : périodes URSSAF et TVA depuis une date ou la première facture", () => {
    expect(
      urssafDetail([
        { start: "2026-02-01", end: "2026-02-28", declarationId: "d", declaredCents: 61_200, estimatedCents: 61_200, rateMissing: false, paid: false },
        { start: "2026-03-01", end: "2026-03-31", declarationId: null, declaredCents: null, estimatedCents: 23_300, rateMissing: false, paid: false },
      ]),
    ).toBe("février 2026 déclaré, non payé : 612,00 € · mars 2026 : environ 233,00 €");
    expect(vatDetail("2026-02-28")).toBe("TVA de vos ventes depuis le 01/03/2026 ; celle de vos achats n'est pas encore connue.");
    expect(vatDetail(null)).toBe("TVA de vos ventes depuis votre première facture ; celle de vos achats n'est pas encore connue.");
  });

  it("import : bouton et opérations déjà connues", () => {
    expect(importButtonLabel(42)).toBe("Importer 42 opérations");
    expect(importButtonLabel(1)).toBe("Importer 1 opération");
    expect(importButtonLabel(0)).toBe("Enregistrer le solde");
    expect(skippedSummary([{ reason: "DEJA_IMPORTEE" }, { reason: "DEJA_IMPORTEE" }, { reason: "JOUR_COUVERT" }])).toBe("2 déjà importées · 1 sur des jours déjà importés depuis un autre fichier");
    expect(skippedSummary([])).toBe("");
  });

  it("aucun mot interdit dans les textes", () => {
    const all = [proposalText({ kind: "RECETTE_SANS_FACTURE" }), vatDetail(null), importButtonLabel(3), skippedSummary([{ reason: "JOUR_COUVERT" }])].join(" ");
    expect(all).not.toMatch(FORBIDDEN);
  });

  it("pointage fait, en une ligne", () => {
    expect(matchedText("PAIEMENT_CREE", "F-2026-0042")).toBe("Paiement noté sur F-2026-0042");
    expect(matchedText("PAIEMENT_RELIE", "F-2026-0039")).toBe("Relié au paiement de F-2026-0039");
    expect(matchedText("RECETTE_SANS_FACTURE", null)).toBe("Recette sans facture");
    expect(matchedText("URSSAF", null)).toBe("Cotisations URSSAF payées");
    expect(matchedText("TVA", null)).toBe("TVA payée");
    expect(matchedText("IGNOREE", null)).toBe("Ignorée");
  });

  it("paiement noté sans opération, en une ligne", () => {
    expect(markText({ matchId: "m", kind: "URSSAF", paidUntil: null, start: "2026-11-01", end: "2026-11-30" })).toBe("Cotisations de novembre 2026 notées payées");
    expect(markText({ matchId: "m", kind: "TVA", paidUntil: "2026-12-09", start: null, end: null })).toBe("TVA notée payée jusqu'au 09/12/2026");
  });
});
