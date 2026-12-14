import { describe, expect, it } from "vitest";
import { invoiceAttachmentName, invoiceEmailPayloadSchema } from "../actions/schemas.js";
import { defaultInvoiceEmail } from "./email-template.js";

describe("email d'une facture ou d'un avoir", () => {
  it("facture : objet, montant TTC et échéance écrits par le code", () => {
    expect(defaultInvoiceEmail({ kind: "FACTURE", number: "F-2026-0012", companyName: "PLOMBERIE DU LAGON", senderName: "Paul", totalTtcCents: 16_200, dueOn: "2027-01-12" })).toEqual({
      subject: "Facture F-2026-0012 — PLOMBERIE DU LAGON",
      text: "Bonjour,\n\nVeuillez trouver ci-joint notre facture n° F-2026-0012 d'un montant de 162,00 € TTC, à régler avant le 12/01/2027.\n\nCordialement,\nPaul — PLOMBERIE DU LAGON",
    });
  });
  it("avoir : pas d'échéance, montant en votre faveur", () => {
    expect(defaultInvoiceEmail({ kind: "AVOIR", number: "A-2026-0001", companyName: "PLOMBERIE DU LAGON", senderName: null, totalTtcCents: 5_400, dueOn: "2026-12-13", creditedNumber: "F-2026-0012" })).toEqual({
      subject: "Avoir A-2026-0001 — PLOMBERIE DU LAGON",
      text: "Bonjour,\n\nVeuillez trouver ci-joint notre avoir n° A-2026-0001 d'un montant de 54,00 € TTC, qui se rapporte à la facture n° F-2026-0012.\n\nCordialement,\nPLOMBERIE DU LAGON",
    });
  });
  it("facture d'acompte et facture de solde : le mot juste dans l'objet et le texte", () => {
    const a = defaultInvoiceEmail({ kind: "ACOMPTE", number: "F-2026-0013", companyName: "PLOMBERIE DU LAGON", senderName: null, totalTtcCents: 13_608, dueOn: "2027-01-12" });
    expect(a.subject).toBe("Facture d'acompte F-2026-0013 — PLOMBERIE DU LAGON");
    expect(a.text).toContain("notre facture d'acompte n° F-2026-0013 d'un montant de 136,08 € TTC, à régler avant le 12/01/2027.");
    const s = defaultInvoiceEmail({ kind: "FACTURE", balance: true, number: "F-2026-0014", companyName: "PLOMBERIE DU LAGON", senderName: null, totalTtcCents: 31_752, dueOn: "2027-01-12" });
    expect(s.subject).toBe("Facture de solde F-2026-0014 — PLOMBERIE DU LAGON");
    expect(s.text).toContain("notre facture de solde n° F-2026-0014 d'un montant de 317,52 € TTC (acomptes déduits)");
  });
  it("facture déposée sur la plateforme : l'email dit que c'est une copie", () => {
    const base = { kind: "FACTURE" as const, number: "F-2026-0012", companyName: "PLOMBERIE DU LAGON", senderName: null, totalTtcCents: 16_200, dueOn: "2027-01-12" };
    expect(defaultInvoiceEmail({ ...base, viaPlatform: true }).text).toContain("\n\nCopie : la facture officielle vous a été transmise par votre plateforme de facturation.\n\nCordialement,");
    expect(defaultInvoiceEmail(base).text).not.toContain("Copie");
  });
  it("nom de la pièce jointe", () => {
    expect(invoiceAttachmentName("F-2026-0012")).toBe("Facture-F-2026-0012.pdf");
    expect(invoiceAttachmentName("A-2026-0001")).toBe("Avoir-A-2026-0001.pdf");
  });
  it("contenu de l'action : strict, numéro F ou A seulement", () => {
    const ok = { invoiceId: "7c9e6679-7425-40de-944b-e07fc1f90ae7", invoiceNumber: "F-2026-0012", pdfSha256: "a".repeat(64), totalTtcCents: 100, to: "a@b.fr", subject: "s", text: "t" };
    expect(invoiceEmailPayloadSchema.safeParse(ok).success).toBe(true);
    expect(invoiceEmailPayloadSchema.safeParse({ ...ok, invoiceNumber: "D-2026-0012" }).success).toBe(false);
    expect(invoiceEmailPayloadSchema.safeParse({ ...ok, extra: 1 }).success).toBe(false);
  });
});
