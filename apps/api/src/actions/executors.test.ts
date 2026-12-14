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
