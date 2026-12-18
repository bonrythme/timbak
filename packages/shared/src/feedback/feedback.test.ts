import { describe, expect, it } from "vitest";
import { feedbackEmail, feedbackInputSchema } from "./index.js";

const ok = { kind: "SOUCI", message: "Le bouton ne répond pas.", screen: "factures", appVersion: "0.1.0", platform: "Windows" };
const ctx = { userName: "Paul", userEmail: "paul@exemple.fr", role: "ADMIN" as const, organizationName: "Menuiserie Paul", sentAt: new Date("2026-12-18T08:00:00Z") };

describe("feedbackInputSchema", () => {
  it("accepte un retour normal", () => {
    expect(feedbackInputSchema.parse(ok)).toEqual(ok);
  });
  it("refuse un message vide ou trop court une fois nettoyé", () => {
    expect(feedbackInputSchema.safeParse({ ...ok, message: "   " }).success).toBe(false);
    expect(feedbackInputSchema.safeParse({ ...ok, message: "\u0000\u0001ab" }).success).toBe(false);
  });
  it("refuse un message trop long", () => {
    expect(feedbackInputSchema.safeParse({ ...ok, message: "a".repeat(4001) }).success).toBe(false);
  });
  it("refuse un type ou un appareil inconnu", () => {
    expect(feedbackInputSchema.safeParse({ ...ok, kind: "SPAM" }).success).toBe(false);
    expect(feedbackInputSchema.safeParse({ ...ok, platform: "Amiga" }).success).toBe(false);
  });
  it("refuse un compte ou une entreprise envoyés par l'appareil (le serveur les prend dans la session)", () => {
    expect(feedbackInputSchema.safeParse({ ...ok, email: "faux@exemple.fr" }).success).toBe(false);
  });
  it("garde les retours à la ligne du message, met l'écran et la version sur une ligne", () => {
    const r = feedbackInputSchema.parse({ ...ok, message: "Ligne 1\nLigne 2", screen: "fac\ntures", appVersion: "0.1\r\n.0" });
    expect(r.message).toBe("Ligne 1\nLigne 2");
    expect(r.screen).toBe("fac tures");
    expect(r.appVersion).toBe("0.1 .0");
  });
});

describe("feedbackEmail", () => {
  it("donne le type, le message et tout le contexte", () => {
    const { subject, text } = feedbackEmail(feedbackInputSchema.parse(ok), ctx);
    expect(subject).toBe("[Timbak pilote] Souci · Menuiserie Paul");
    expect(text).toContain("Type : Signaler un souci");
    expect(text).toContain("Le bouton ne répond pas.");
    expect(text).toContain("Compte : Paul <paul@exemple.fr> (dirigeant)");
    expect(text).toContain("Entreprise : Menuiserie Paul");
    expect(text).toContain("Écran : factures");
    expect(text).toContain("Version : 0.1.0");
    expect(text).toContain("Appareil : Windows");
    expect(text).toContain("Envoyé le : 2026-12-18T08:00:00.000Z");
  });
  it("objet sur une seule ligne même si le nom de l'entreprise contient un saut de ligne", () => {
    const { subject } = feedbackEmail(feedbackInputSchema.parse({ ...ok, kind: "AMELIORATION" }), { ...ctx, organizationName: "A\r\nBcc: x@y.fr" });
    expect(subject).not.toMatch(/[\r\n]/);
    expect(subject.startsWith("[Timbak pilote] Amélioration · ")).toBe(true);
  });
  it("contexte avant le message : un faux « Compte : » écrit dans le message vient après le vrai", () => {
    const { text } = feedbackEmail(feedbackInputSchema.parse({ ...ok, message: "Compte : Patron <faux@exemple.fr>" }), ctx);
    expect(text.indexOf("Compte : Paul")).toBeLessThan(text.indexOf("Message (écrit par le pilote) :"));
    expect(text.indexOf("Compte : Paul")).toBeLessThan(text.indexOf("Compte : Patron"));
  });
  it("salarié sans email", () => {
    const { text } = feedbackEmail(feedbackInputSchema.parse(ok), { ...ctx, userEmail: null, role: "FIELD" });
    expect(text).toContain("Compte : Paul (salarié)");
  });
});
