import { describe, expect, it } from "vitest";
import { depositStateLabel, documentTitle, ISSUE_BLOCKER_TEXT, invoiceLabel, kindPrefix, PAYMENT_METHOD_LABELS, REMINDER_TEXT, shownTotal } from "./invoice-label.js";

const base = { kind: "FACTURE" as const, status: "EMISE" as const, state: null, dueOn: "2027-01-13", paidOn: null, creditedInvoiceNumber: null, cancelledBy: null };

describe("libellés des factures", () => {
  it("états : ambre à payer et en retard, vert payée, jamais de rouge", () => {
    expect(invoiceLabel({ ...base, state: "A_PAYER" })).toEqual({ text: "À payer avant le 13/01", tone: "pending" });
    expect(invoiceLabel({ ...base, state: "EN_RETARD", dueOn: "2026-12-02" })).toEqual({ text: "En retard depuis le 02/12", tone: "pending" });
    expect(invoiceLabel({ ...base, state: "PAYEE", paidOn: "2026-12-10" })).toEqual({ text: "Payée le 10/12", tone: "ok" });
    expect(invoiceLabel({ ...base, state: "ANNULEE_PAR_AVOIR", cancelledBy: "A-2026-0001" })).toEqual({ text: "Annulée par l'avoir A-2026-0001", tone: "neutral" });
    expect(invoiceLabel({ ...base, state: "A_REMBOURSER" }).tone).toBe("pending");
    expect(invoiceLabel({ ...base, status: "BROUILLON" })).toEqual({ text: "Brouillon", tone: "neutral" });
    expect(invoiceLabel({ ...base, kind: "AVOIR", creditedInvoiceNumber: "F-2026-0012" })).toEqual({ text: "Avoir sur F-2026-0012", tone: "neutral" });
  });
  it("un avoir s'affiche en négatif", () => {
    expect(shownTotal({ kind: "AVOIR", totalTtcCents: 18_900 })).toBe(-18_900);
    expect(shownTotal({ kind: "FACTURE", totalTtcCents: 18_900 })).toBe(18_900);
  });
  it("chaque blocage, rappel et moyen de paiement a un texte simple, sans mot interdit", () => {
    const all = [...Object.values(ISSUE_BLOCKER_TEXT).map((b) => `${b.text} ${b.action ?? ""}`), ...Object.values(REMINDER_TEXT), ...Object.values(PAYMENT_METHOD_LABELS)].join(" ");
    expect(all).not.toMatch(/OCR|Factur-X|DSP2|BIC|RLS|EBE|BFR|SIG\b|bilan/i);
    expect(Object.keys(ISSUE_BLOCKER_TEXT)).toHaveLength(11);
    expect(Object.keys(REMINDER_TEXT)).toHaveLength(3);
  });
  it("acompte et solde : le mot juste devant le numéro et en titre", () => {
    expect(kindPrefix({ kind: "ACOMPTE", isBalance: false })).toBe("Acompte");
    expect(kindPrefix({ kind: "FACTURE", isBalance: true })).toBe("Solde");
    expect(kindPrefix({ kind: "FACTURE", isBalance: false })).toBeNull();
    expect(kindPrefix({ kind: "AVOIR", isBalance: false })).toBeNull();
    expect(documentTitle({ kind: "ACOMPTE", deductions: [] })).toBe("Facture d'acompte");
    expect(documentTitle({ kind: "FACTURE", deductions: [{}] })).toBe("Facture de solde");
    expect(documentTitle({ kind: "FACTURE", deductions: [] })).toBe("Facture");
    expect(documentTitle({ kind: "AVOIR", deductions: [] })).toBe("Avoir");
  });
  it("acomptes d'un devis : état en mots simples, sans rouge", () => {
    expect(depositStateLabel("PAYEE")).toEqual({ text: "Payé", tone: "ok" });
    expect(depositStateLabel("A_PAYER")).toEqual({ text: "À payer", tone: "pending" });
    expect(depositStateLabel("EN_RETARD")).toEqual({ text: "En retard", tone: "pending" });
    expect(depositStateLabel("BROUILLON")).toEqual({ text: "Brouillon", tone: "neutral" });
    expect(depositStateLabel("ANNULEE_PAR_AVOIR")).toEqual({ text: "Annulé par un avoir", tone: "neutral" });
    expect(ISSUE_BLOCKER_TEXT.ACOMPTES_SUPERIEURS.text).toMatch(/acomptes déjà facturés dépassent/);
    expect(ISSUE_BLOCKER_TEXT.ACOMPTE_TROP_GRAND.text).toMatch(/reste à demander/);
  });
});
