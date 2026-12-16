import { describe, expect, it } from "vitest";
import type { LightDetail } from "@timbak/shared";
import { requestBadge, requestErrorText, lightSentence, wishedText, REQUEST_TEXT, replyMode } from "./requests-text.js";

const detail = (over: Partial<LightDetail> = {}): LightDetail => ({ reason: null, lines: [], missing: [], restockKnown: true, slot: null, staleAgenda: null, question: null, ...over });
const slot = { date: "2026-12-17", debut: "09:00", fin: "10:30" };

describe("textes des demandes", () => {
  it("pastille : mot + ton, jamais rouge", () => {
    expect(requestBadge({ readingState: "LUE", light: "VERT" })).toEqual({ text: "Prête", tone: "ok" });
    expect(requestBadge({ readingState: "LUE", light: "ORANGE" })).toEqual({ text: "Avec délai", tone: "pending" });
    expect(requestBadge({ readingState: "LUE", light: "ROUGE" })).toEqual({ text: "À préciser", tone: "pending" });
    expect(requestBadge({ readingState: "A_LIRE", light: null })).toEqual({ text: "Lecture en cours", tone: "neutral" });
    expect(requestBadge({ readingState: "EN_COURS", light: null })).toEqual({ text: "Lecture en cours", tone: "neutral" });
    expect(requestBadge({ readingState: "A_LIRE_VOUS_MEME", light: null })).toEqual({ text: "À lire vous-même", tone: "pending" });
    expect(requestBadge({ readingState: "INDESIRABLE", light: null })).toEqual({ text: "Probablement indésirable", tone: "neutral" });
  });
  it("phrase de couleur : créneau en « 9 h 00 », délai inconnu, pas de place", () => {
    expect(lightSentence("VERT", detail({ slot }))).toBe("Devis prêt à préparer · créneau proposé jeudi 17 décembre, de 9 h 00 à 10 h 30");
    expect(lightSentence("ORANGE", detail({ reason: "STOCK", restockKnown: false, missing: ["Carrelage"] }))).toBe("À commander, délai inconnu : Carrelage");
    expect(lightSentence("ORANGE", detail({ reason: "STOCK", missing: ["Carrelage"], slot }))).toBe("À commander : Carrelage · créneau proposé jeudi 17 décembre, de 9 h 00 à 10 h 30");
    expect(lightSentence("ORANGE", detail({ reason: "PLANNING", slot }))).toBe("Pas de place dans la période demandée · premier créneau libre jeudi 17 décembre, de 9 h 00 à 10 h 30");
    expect(lightSentence("ORANGE", detail({ reason: "PLANNING" }))).toBe("Pas de place dans les 4 prochains mois");
    expect(lightSentence("ORANGE", detail({ reason: "HORAIRES" }))).toBe("Indiquez vos jours et horaires dans les réglages du planning pour proposer un créneau");
    expect(lightSentence("ROUGE", detail({ reason: "NON_RELIE" }))).toBe("Une partie de la demande ne correspond à rien dans votre catalogue");
    expect(lightSentence("ROUGE", detail({ reason: "QUANTITE" }))).toBe("Quantité à préciser");
    expect(lightSentence("ROUGE", detail({ reason: "PAS_CLAIR" }))).toBe("Demande à préciser");
    expect(lightSentence("ROUGE", detail({ reason: "VIDE" }))).toBe("Rien de précis n'est demandé");
    expect(lightSentence(null, null)).toBeNull();
  });
  it("période souhaitée et refus en mots simples", () => {
    expect(wishedText({ kind: "ASAP", date: null })).toBe("Dès que possible");
    expect(wishedText({ kind: "SEMAINE", date: null })).toBe("Cette semaine");
    expect(wishedText({ kind: "MOIS", date: null })).toBe("Ce mois-ci");
    expect(wishedText({ kind: "DATE", date: "2027-01-01" })).toBe("Le vendredi 1er janvier");
    expect(requestErrorText("IDENTITE_MANQUANTE")).toBe("Complétez d'abord la raison sociale et le SIRET de votre entreprise : ils apparaissent sur la page de votre lien.");
    expect(requestErrorText("A_PRECISER")).toBe("Cette demande est à préciser avant de préparer un devis.");
    expect(requestErrorText("INCONNU")).toBeNull();
  });
  it("aucun mot interdit", () => {
    const all = JSON.stringify(REQUEST_TEXT);
    for (const bad of ["OCR", "ICS", "URL", "IA ", "LLM", "token", "jeton"]) expect(all).not.toContain(bad);
  });
});

describe("replyMode : que propose la fiche pour répondre ?", () => {
  const d = (over: object = {}) => ({ readingState: "LUE", light: "VERT", contactConfirmed: true, contact: { email: "a@b.fr", phone: "0612345678" }, ...over }) as Parameters<typeof replyMode>[0];
  it("email confirmé : répondre (vert, orange, à lire vous-même) ou poser la question (à préciser)", () => {
    expect(replyMode(d())).toEqual({ kind: "REPONDRE" });
    expect(replyMode(d({ light: "ORANGE" }))).toEqual({ kind: "REPONDRE" });
    expect(replyMode(d({ readingState: "A_LIRE_VOUS_MEME", light: null }))).toEqual({ kind: "REPONDRE" });
    expect(replyMode(d({ light: "ROUGE" }))).toEqual({ kind: "QUESTION" });
  });
  it("email pas encore vérifié : le dire ; téléphone seul : appeler", () => {
    expect(replyMode(d({ contactConfirmed: false }))).toEqual({ kind: "VERIFIER_EMAIL" });
    expect(replyMode(d({ contact: { email: null, phone: "06 12 34 56 78" } }))).toEqual({ kind: "APPELER", phone: "06 12 34 56 78" });
    expect(replyMode(d({ contact: { email: null, phone: null } }))).toBeNull();
  });
  it("lecture en cours ou indésirable : rien", () => {
    for (const readingState of ["A_LIRE", "EN_COURS", "INDESIRABLE"]) expect(replyMode(d({ readingState, light: null }))).toBeNull();
  });
});
