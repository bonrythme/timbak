import { describe, expect, it } from "vitest";
import { defaultReminderEmail } from "./email.js";

/** Mots interdits dans l'interface et dans ce qui part au client (CLAUDE.md §7). */
const FORBIDDEN = ["OCR", "Factur-X", "DSP2", "BIC", "RLS", "EBE", "BFR", "SIG", "PDP", "PPF", "Peppol", "XML", "OAuth", "KYC", "API", "e-reporting", "B2C", "flux"];
const base = { number: "F-2027-0012", balanceCents: 48000, dueOn: "2027-01-15", companyName: "Garage Rivière", senderName: "Paul Hoarau", professional: true, address: "VOUS" as const };
const mail = (o: Partial<Parameters<typeof defaultReminderEmail>[0]> = {}) => defaultReminderEmail({ step: 1, ...base, ...o });

describe("defaultReminderEmail — modèles fixes, ton gradué", () => {
  it("objet, numéro, reste à payer, échéance, signature", () => {
    for (const step of [1, 2, 3] as const) {
      const m = mail({ step });
      expect(m.subject).toBe("Relance — Facture F-2027-0012 — Garage Rivière");
      expect(m.text).toContain("F-2027-0012");
      expect(m.text).toContain("480,00 €");
      expect(m.text).toContain("15/01/2027");
      expect(m.text.endsWith("Paul Hoarau — Garage Rivière")).toBe(true);
    }
    expect(mail({ senderName: null }).text.endsWith("\nGarage Rivière")).toBe(true);
  });

  it("objet jamais plus long que 200 caractères, même avec un très long nom d'entreprise", () => {
    const m = mail({ companyName: "Société ".repeat(25).trim() });
    expect(m.subject.length).toBeLessThanOrEqual(200);
    expect(m.subject.startsWith("Relance — Facture F-2027-0012 — Société")).toBe(true);
    expect(m.subject.endsWith("…")).toBe(true);
  });

  it("ton gradué : courtois, ferme, dernier rappel", () => {
    expect(mail({ step: 1 }).text).toContain("Petit rappel");
    expect(mail({ step: 1 }).text).toContain("ne pas tenir compte de ce message");
    expect(mail({ step: 2 }).text).toContain("Sauf erreur de notre part");
    expect(mail({ step: 3 }).text).toContain("Dernier rappel avant d'autres démarches");
  });

  it("indemnité de 40 € seulement à la 3e relance d'un client professionnel", () => {
    expect(mail({ step: 3, professional: true }).text).toContain("indemnité forfaitaire de 40 € pour frais de recouvrement");
    expect(mail({ step: 3, professional: false }).text).not.toContain("40 €");
    expect(mail({ step: 2, professional: true }).text).not.toContain("40 €");
    expect(mail({ step: 1, professional: true }).text).not.toContain("40 €");
  });

  it("tutoiement ou vouvoiement selon la Mémoire d'entreprise", () => {
    for (const step of [1, 2, 3] as const) {
      for (const professional of [true, false]) {
        const tu = mail({ step, professional, address: "TU" }).text;
        const vous = mail({ step, professional, address: "VOUS" }).text;
        expect(tu).not.toMatch(/\b(vous|votre|vos)\b/i);
        expect(vous).not.toMatch(/\b(tu|ton|ta|tes|toi|te)\b/i);
        expect(tu).not.toBe(vous);
      }
    }
  });

  it("aucun mot technique interdit", () => {
    for (const step of [1, 2, 3] as const) {
      for (const address of ["TU", "VOUS"] as const) {
        const m = mail({ step, address });
        for (const w of FORBIDDEN) expect(`${m.subject} ${m.text}`).not.toMatch(new RegExp(`\\b${w}\\b`));
      }
    }
  });
});
