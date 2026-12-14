import { describe, expect, it } from "vitest";
import { clientInputSchema } from "../quotes/schemas.js";
import { counterStartSchema, creditNoteRequestSchema, depositDraftInputSchema, invoiceDraftInputSchema, invoiceSettingsSchema, issueRequestSchema, paymentRequestSchema } from "./schemas.js";

const line = { catalogItemId: null, label: "Pose", unit: "HEURE", qtyMilli: 2_000, unitPriceCents: 4_500, vatCategory: "NORMAL", nature: "SERVICE" };
const draft = { clientId: null, quoteId: null, site: null, operationDate: "2026-12-12", purchaseOrder: "", paymentDays: 30, note: null, lines: [line] };

describe("schémas des factures", () => {
  it("brouillon : délai 0..60, nature obligatoire, bon de commande vide → null", () => {
    expect(invoiceDraftInputSchema.parse(draft).purchaseOrder).toBeNull();
    expect(() => invoiceDraftInputSchema.parse({ ...draft, paymentDays: 61 })).toThrow();
    expect(() => invoiceDraftInputSchema.parse({ ...draft, lines: [{ ...line, nature: undefined }] })).toThrow();
    expect(() => invoiceDraftInputSchema.parse({ ...draft, lines: [{ ...line, unit: "PIECE", qtyMilli: 1_500 }] })).toThrow();
    expect(() => invoiceDraftInputSchema.parse({ ...draft, extra: 1 })).toThrow();
  });
  it("réglages : numéro de TVA français, capital positif", () => {
    const s = { paymentDays: 30, latePenaltyText: "x", discountText: "néant", vatNumber: "FR83404833048", vatNumberConfirmed: true, shareCapitalCents: 100_000, registration: null, vatOnDebits: false, approvedCenter: false };
    expect(invoiceSettingsSchema.parse(s).vatNumber).toBe("FR83404833048");
    expect(() => invoiceSettingsSchema.parse({ ...s, vatNumber: "DE123" })).toThrow();
    expect(() => invoiceSettingsSchema.parse({ ...s, shareCapitalCents: 0 })).toThrow();
    expect(() => invoiceSettingsSchema.parse({ ...s, vatNumber: null, vatNumberConfirmed: true })).toThrow();
  });
  it("émission : version et total vus à l'aperçu", () => {
    expect(issueRequestSchema.parse({ updatedAt: "2026-12-14T10:00:00.000Z", totalTtcCents: 0 }).totalTtcCents).toBe(0);
    expect(() => issueRequestSchema.parse({ updatedAt: "x", totalTtcCents: 1 })).toThrow();
  });
  it("avoir : tout, ou des lignes avec quantité > 0", () => {
    expect(creditNoteRequestSchema.parse({ mode: "TOUT", reason: "" }).reason).toBeNull();
    const id = crypto.randomUUID();
    expect(creditNoteRequestSchema.parse({ mode: "LIGNES", lines: [{ lineId: id, qtyMilli: 1_000, backToStock: true }], reason: null }).lines).toHaveLength(1);
    expect(() => creditNoteRequestSchema.parse({ mode: "LIGNES", lines: [], reason: null })).toThrow();
    expect(() => creditNoteRequestSchema.parse({ mode: "LIGNES", lines: [{ lineId: id, qtyMilli: 0, backToStock: false }], reason: null })).toThrow();
    expect(() => creditNoteRequestSchema.parse({ mode: "LIGNES", lines: [{ lineId: id, qtyMilli: 1, backToStock: false }, { lineId: id, qtyMilli: 1, backToStock: false }], reason: null })).toThrow();
  });
  it("paiement : montant > 0, date réelle, moyen connu", () => {
    expect(paymentRequestSchema.parse({ paidOn: "2026-12-14", method: "CHEQUE", amountCents: 1 }).method).toBe("CHEQUE");
    expect(() => paymentRequestSchema.parse({ paidOn: "2026-02-30", method: "CHEQUE", amountCents: 1 })).toThrow();
    expect(() => paymentRequestSchema.parse({ paidOn: "2026-12-14", method: "BITCOIN", amountCents: 1 })).toThrow();
    expect(() => paymentRequestSchema.parse({ paidOn: "2026-12-14", method: "CHEQUE", amountCents: 0 })).toThrow();
  });
  it("numéro de départ : dernier numéro émis ailleurs, 0..999 999", () => {
    expect(counterStartSchema.parse({ lastNumber: 41 }).lastNumber).toBe(41);
    expect(() => counterStartSchema.parse({ lastNumber: -1 })).toThrow();
  });
  it("fiche client : type et SIREN (clé vérifiée), facultatifs pour les anciennes fiches", () => {
    const c = { name: "SARL Hoarau", email: null, phone: null, addressLine1: null, addressLine2: null, postalCode: null, city: null };
    expect(clientInputSchema.parse(c)).toMatchObject({ kind: null, siren: null });
    expect(clientInputSchema.parse({ ...c, kind: "PROFESSIONNEL", siren: "732 829 320" }).siren).toBe("732829320");
    expect(() => clientInputSchema.parse({ ...c, kind: "PROFESSIONNEL", siren: "732829321" })).toThrow();
    expect(() => clientInputSchema.parse({ ...c, kind: "PARTICULIER", siren: "732829320" })).toThrow();
  });
});

describe("brouillon de facture d'acompte", () => {
  const base = { operationDate: "2026-12-14", paymentDays: 30, note: null };
  it("valeur selon le mode", () => {
    expect(depositDraftInputSchema.safeParse({ ...base, mode: "DEVIS", value: null }).success).toBe(true);
    expect(depositDraftInputSchema.safeParse({ ...base, mode: "DEVIS", value: 10 }).success).toBe(false);
    expect(depositDraftInputSchema.safeParse({ ...base, mode: "POURCENTAGE", value: 3000 }).success).toBe(true);
    expect(depositDraftInputSchema.safeParse({ ...base, mode: "POURCENTAGE", value: 10_001 }).success).toBe(false);
    expect(depositDraftInputSchema.safeParse({ ...base, mode: "MONTANT", value: null }).success).toBe(false);
    expect(depositDraftInputSchema.safeParse({ ...base, mode: "MONTANT", value: 13_608 }).success).toBe(true);
  });
});
