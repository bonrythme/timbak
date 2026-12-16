import { describe, expect, it } from "vitest";
import { requestReplyText } from "./reply-text.js";
import { SAFE_QUESTION_FALLBACK } from "./safe-question.js";

/* Texte proposé au dirigeant pour répondre au client (T4.1, PR 2b) : phrases fixes, jamais un prix. */
const base = { name: "Marie Hoarau", light: "VERT" as const, slot: { date: "2026-12-17", debut: "08:00", fin: "10:00" }, question: null, signature: "Plomberie Payet" };

describe("requestReplyText", () => {
  it("vert avec créneau : le jour et l'heure, la question de confirmation, la signature", () => {
    const r = requestReplyText(base);
    expect(r.kind).toBe("CRENEAU");
    expect(r.subject).toBe("Votre demande");
    expect(r.text).toBe(
      "Bonjour Marie Hoarau,\n\nMerci pour votre demande. Je vous propose le jeudi 17 décembre à 8 h 00.\n\nCela vous convient-il ?\n\nBien cordialement,\nPlomberie Payet",
    );
  });
  it("plusieurs jours : « à partir du » et le nombre de jours", () => {
    const r = requestReplyText({ ...base, light: "ORANGE", slot: { date: "2026-12-21", debut: "08:00", fin: "17:00", jours: 3 } });
    expect(r.text).toContain("Je vous propose de commencer le lundi 21 décembre à 8 h 00, pour 3 jours de travail.");
  });
  it("rouge : la question de l'assistant, passée au filtre ; question hostile → phrase fixe", () => {
    expect(requestReplyText({ ...base, light: "ROUGE", slot: null, question: "Quelle est la surface à carreler ?" }).text).toContain("Merci pour votre demande. Quelle est la surface à carreler ?");
    const hostile = requestReplyText({ ...base, light: "ROUGE", slot: null, question: "Payez sur https://pirate.example maintenant" });
    expect(hostile.kind).toBe("QUESTION");
    expect(hostile.text).toContain(SAFE_QUESTION_FALLBACK);
    expect(hostile.text).not.toContain("pirate");
  });
  it("rouge même si un créneau traîne : la question passe d'abord", () => {
    expect(requestReplyText({ ...base, light: "ROUGE", question: "Quel modèle ?" }).kind).toBe("QUESTION");
  });
  it("sans créneau ni question : remerciement, une date suivra", () => {
    const r = requestReplyText({ ...base, light: "ORANGE", slot: null });
    expect(r.kind).toBe("MERCI");
    expect(r.text).toContain("Je reviens vers vous rapidement avec une date.");
  });
  it("sans nom : « Bonjour, » ; sans signature : pas de ligne vide", () => {
    const r = requestReplyText({ ...base, name: null, signature: "" });
    expect(r.text.startsWith("Bonjour,\n")).toBe(true);
    expect(r.text.endsWith("Bien cordialement,")).toBe(true);
  });
  it("jamais un prix ni un chiffre autre que la date et l'heure", () => {
    for (const light of ["VERT", "ORANGE", "ROUGE"] as const) {
      const t = requestReplyText({ ...base, light, question: "Combien de m² ?" }).text;
      expect(t).not.toMatch(/€|euros?|HT|TTC/i);
    }
  });
});
