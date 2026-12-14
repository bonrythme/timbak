import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createFakeSender } from "../providers/email.js";
import { executeAction } from "./executors.js";

const payload = { to: "client@exemple.invalid", subject: "Votre devis", text: "Bonjour" };
const context = { fromName: "Menuiserie Payet", replyTo: "paul@exemple.fr" };

describe("registre d'exécuteurs", () => {
  it("EMAIL : envoie le contenu validé, une fois", async () => {
    const email = createFakeSender();
    expect(await executeAction("EMAIL", payload, { email }, context)).toEqual({ ok: true });
    expect(email.sentEmails).toEqual([{ ...payload, ...context }]);
  });
  it("contenu devenu invalide → ERREUR, rien n'est envoyé", async () => {
    const email = createFakeSender();
    expect(await executeAction("EMAIL", { to: "x" }, { email }, context)).toEqual({ ok: false, outcome: "ERREUR" });
    expect(email.sentEmails).toHaveLength(0);
  });
  it("type inconnu → ERREUR", async () => {
    const email = createFakeSender();
    expect(await executeAction("INCONNU" as never, payload, { email }, context)).toEqual({ ok: false, outcome: "ERREUR" });
  });
  it("refus du service d'envoi → REFUSE remonté tel quel", async () => {
    const email = { ...createFakeSender(), sendEmail: async () => ({ ok: false as const, outcome: "REFUSE" as const }) };
    expect(await executeAction("EMAIL", payload, { email }, context)).toEqual({ ok: false, outcome: "REFUSE" });
  });
});

describe("exécuteur QUOTE_EMAIL (T2.2 étape 2)", () => {
  const pdf = new Uint8Array([0x25, 0x50, 0x44, 0x46, 1, 2, 3]);
  const sha = createHash("sha256").update(pdf).digest("hex");
  const quotePayload = {
    quoteId: "7d1f6a2e-3c4b-4e5f-8a9b-0c1d2e3f4a5b",
    quoteNumber: "D-2026-0001",
    pdfSha256: sha,
    totalTtcCents: 125400,
    to: "client@exemple.invalid",
    toName: "Mme Dupont",
    subject: "Devis D-2026-0001",
    text: "Bonjour",
  };
  const loader = (found: { number: string; pdf: Uint8Array; sha256: string; status?: string } | null) =>
    vi.fn(async () => (found ? { status: "SIGNE", ...found } : null));

  it("envoie le PDF relu en base, en pièce jointe nommée d'après le numéro, avec le contexte", async () => {
    const email = createFakeSender();
    const loadQuotePdf = loader({ number: "D-2026-0001", pdf, sha256: sha });
    expect(await executeAction("QUOTE_EMAIL", quotePayload, { email, loadQuotePdf }, context)).toEqual({ ok: true });
    expect(loadQuotePdf).toHaveBeenCalledWith(quotePayload.quoteId);
    expect(email.sentEmails).toHaveLength(1);
    const sent = email.sentEmails[0]!;
    expect(sent).toMatchObject({ to: "client@exemple.invalid", toName: "Mme Dupont", subject: "Devis D-2026-0001", text: "Bonjour", ...context });
    expect(sent.attachments).toEqual([{ name: "Devis-D-2026-0001.pdf", content: pdf }]);
    expect(sent).not.toHaveProperty("quoteId");
  });
  it("empreinte du PDF en base différente de celle validée → ERREUR, rien n'est envoyé", async () => {
    const email = createFakeSender();
    const other = new Uint8Array([9, 9, 9]);
    const res = await executeAction("QUOTE_EMAIL", quotePayload, { email, loadQuotePdf: loader({ number: "D-2026-0001", pdf: other, sha256: sha }) }, context);
    expect(res).toEqual({ ok: false, outcome: "ERREUR" });
    expect(email.sentEmails).toHaveLength(0);
  });
  it("empreinte enregistrée différente → ERREUR ; PDF introuvable → ERREUR ; pas de lecteur de PDF → ERREUR", async () => {
    const email = createFakeSender();
    expect(await executeAction("QUOTE_EMAIL", quotePayload, { email, loadQuotePdf: loader({ number: "D-2026-0001", pdf, sha256: "b".repeat(64) }) }, context)).toEqual({ ok: false, outcome: "ERREUR" });
    expect(await executeAction("QUOTE_EMAIL", quotePayload, { email, loadQuotePdf: loader(null) }, context)).toEqual({ ok: false, outcome: "ERREUR" });
    expect(await executeAction("QUOTE_EMAIL", quotePayload, { email }, context)).toEqual({ ok: false, outcome: "ERREUR" });
    expect(email.sentEmails).toHaveLength(0);
  });
  it("numéro en base différent de celui validé → ERREUR", async () => {
    const email = createFakeSender();
    expect(await executeAction("QUOTE_EMAIL", quotePayload, { email, loadQuotePdf: loader({ number: "D-2026-0002", pdf, sha256: sha }) }, context)).toEqual({ ok: false, outcome: "ERREUR" });
  });
  it("devis plus signé ni accepté (refusé, annulé, remplacé) → ERREUR ; accepté → envoyé", async () => {
    const email = createFakeSender();
    for (const status of ["REFUSE", "ANNULE", "REMPLACE"]) {
      expect(await executeAction("QUOTE_EMAIL", quotePayload, { email, loadQuotePdf: loader({ number: "D-2026-0001", pdf, sha256: sha, status }) }, context)).toEqual({ ok: false, outcome: "ERREUR" });
    }
    expect(email.sentEmails).toHaveLength(0);
    expect(await executeAction("QUOTE_EMAIL", quotePayload, { email, loadQuotePdf: loader({ number: "D-2026-0001", pdf, sha256: sha, status: "ACCEPTE" }) }, context)).toEqual({ ok: true });
  });
  it("panne de lecture du PDF → ERREUR immédiate, rien n'est envoyé", async () => {
    const email = createFakeSender();
    const loadQuotePdf = vi.fn(async () => {
      throw new Error("base indisponible");
    });
    expect(await executeAction("QUOTE_EMAIL", quotePayload, { email, loadQuotePdf }, context)).toEqual({ ok: false, outcome: "ERREUR" });
    expect(email.sentEmails).toHaveLength(0);
  });
});

describe("exécuteur INVOICE_EMAIL (T2.3)", () => {
  const pdf = Buffer.from("%PDF-1.7 facture");
  const sha = createHash("sha256").update(pdf).digest("hex");
  const invoicePayload = {
    invoiceId: "7c9e6679-7425-40de-944b-e07fc1f90ae7",
    invoiceNumber: "F-2026-0042",
    pdfSha256: sha,
    totalTtcCents: 16_200,
    to: "client@exemple.invalid",
    subject: "Facture F-2026-0042",
    text: "Bonjour",
  };
  const loader = (doc: { number: string; pdf: Buffer; sha256: string; status?: string } | null) => async () => (doc ? { status: "EMISE", ...doc } : null);

  it("PDF émis intact → envoyé avec la pièce jointe Facture-F-….pdf", async () => {
    const email = createFakeSender();
    expect(await executeAction("INVOICE_EMAIL", invoicePayload, { email, loadInvoicePdf: loader({ number: "F-2026-0042", pdf, sha256: sha }) }, context)).toEqual({ ok: true });
    expect(email.sentEmails[0]!.attachments![0]!.name).toBe("Facture-F-2026-0042.pdf");
  });
  it("avoir → pièce jointe Avoir-A-….pdf", async () => {
    const email = createFakeSender();
    const p = { ...invoicePayload, invoiceNumber: "A-2026-0001" };
    expect(await executeAction("INVOICE_EMAIL", p, { email, loadInvoicePdf: loader({ number: "A-2026-0001", pdf, sha256: sha }) }, context)).toEqual({ ok: true });
    expect(email.sentEmails[0]!.attachments![0]!.name).toBe("Avoir-A-2026-0001.pdf");
  });
  it("PDF remplacé, empreinte différente, numéro différent, pas émise, introuvable ou panne → ERREUR, rien ne part", async () => {
    const email = createFakeSender();
    const other = Buffer.from("%PDF-1.7 autre");
    const cases = [
      loader({ number: "F-2026-0042", pdf: other, sha256: sha }),
      loader({ number: "F-2026-0042", pdf, sha256: "b".repeat(64) }),
      loader({ number: "F-2026-0043", pdf, sha256: sha }),
      loader({ number: "F-2026-0042", pdf, sha256: sha, status: "BROUILLON" }),
      loader(null),
      async () => {
        throw new Error("base indisponible");
      },
    ];
    for (const loadInvoicePdf of cases) expect(await executeAction("INVOICE_EMAIL", invoicePayload, { email, loadInvoicePdf }, context)).toEqual({ ok: false, outcome: "ERREUR" });
    expect(await executeAction("INVOICE_EMAIL", invoicePayload, { email }, context)).toEqual({ ok: false, outcome: "ERREUR" });
    expect(await executeAction("INVOICE_EMAIL", { ...invoicePayload, invoiceNumber: "D-2026-0001" }, { email, loadInvoicePdf: loader({ number: "D-2026-0001", pdf, sha256: sha }) }, context)).toEqual({ ok: false, outcome: "ERREUR" });
    expect(email.sentEmails).toHaveLength(0);
  });
});

describe("exécuteur INVOICE_REMINDER (T2.5) : garde juste avant l'envoi", () => {
  const pdf = Buffer.from("%PDF-1.7 facture");
  const sha = createHash("sha256").update(pdf).digest("hex");
  const reminder = {
    invoiceId: "7c9e6679-7425-40de-944b-e07fc1f90ae7",
    invoiceNumber: "F-2027-0012",
    step: 2,
    pdfSha256: sha,
    balanceCents: 48_000,
    dueOn: "2027-01-15",
    to: "garage@exemple.invalid",
    toName: "Garage Rivière",
    subject: "Relance — Facture F-2027-0012 — Plomberie",
    text: "Bonjour,\nSauf erreur de notre part…",
  };
  const loadInvoicePdf = async () => ({ number: "F-2027-0012", status: "EMISE", pdf, sha256: sha });
  const state = (s: Partial<{ status: string; balanceCents: number; excluded: boolean }> | null) => async () => (s ? { status: "EMISE", balanceCents: 48_000, excluded: false, ...s } : null);

  it("facture inchangée → la relance part une fois, texte exact, facture jointe", async () => {
    const email = createFakeSender();
    expect(await executeAction("INVOICE_REMINDER", reminder, { email, loadInvoicePdf, loadReminderState: state({}) }, context)).toEqual({ ok: true });
    expect(email.sentEmails).toHaveLength(1);
    expect(email.sentEmails[0]).toMatchObject({ to: reminder.to, toName: reminder.toName, subject: reminder.subject, text: reminder.text, ...context });
    expect(email.sentEmails[0]!.attachments).toEqual([{ name: "Facture-F-2027-0012.pdf", content: pdf }]);
  });

  it("reste à payer changé, facture exclue (arrêtée, rejetée, refusée, payée), plus émise, introuvable ou panne → ERREUR, rien ne part", async () => {
    const email = createFakeSender();
    const cases = [
      state({ balanceCents: 18_000 }),
      state({ excluded: true }),
      state({ status: "BROUILLON" }),
      state(null),
      async () => {
        throw new Error("base indisponible");
      },
    ];
    for (const loadReminderState of cases) expect(await executeAction("INVOICE_REMINDER", reminder, { email, loadInvoicePdf, loadReminderState }, context)).toEqual({ ok: false, outcome: "ERREUR" });
    // Sans lecteur d'état : jamais d'envoi à l'aveugle.
    expect(await executeAction("INVOICE_REMINDER", reminder, { email, loadInvoicePdf }, context)).toEqual({ ok: false, outcome: "ERREUR" });
    // PDF remplacé : même contrôle que l'envoi d'une facture.
    const other = async () => ({ number: "F-2027-0012", status: "EMISE", pdf: Buffer.from("%PDF autre"), sha256: sha });
    expect(await executeAction("INVOICE_REMINDER", reminder, { email, loadInvoicePdf: other, loadReminderState: state({}) }, context)).toEqual({ ok: false, outcome: "ERREUR" });
    expect(email.sentEmails).toHaveLength(0);
  });
});
