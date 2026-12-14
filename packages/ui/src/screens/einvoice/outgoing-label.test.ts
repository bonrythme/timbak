import { describe, expect, it } from "vitest";
import { emailActions, FORBIDDEN_WORDS, issueBannerText, outgoingStatusText, refusedCardTitle, routeLines } from "./outgoing-label.js";

const info = (label: Parameters<typeof outgoingStatusText>[0]["label"], o: Partial<Parameters<typeof outgoingStatusText>[0]> = {}) => ({ label, reason: null, note: null, canSend: false, paymentReported: false, ...o });

describe("libellés de l'envoi par la plateforme (T2.4 étape 3b)", () => {
  it("suivi 3b : facture partie par la plateforme → l'email devient une copie, en bouton secondaire", () => {
    for (const l of ["EN_COURS", "A_VERIFIER", "DEPOSEE", "RECUE", "APPROUVEE"] as const)
      expect(emailActions(info(l))).toEqual({ emailButton: "Envoyer une copie par email", emailPrimary: false, correctPrimary: false, noEmailText: "Aucune copie envoyée par email." });
    expect(emailActions(null)).toEqual({ emailButton: "Envoyer au client", emailPrimary: true, correctPrimary: false, noEmailText: "Pas encore envoyée au client." });
    expect(emailActions(info("PAS_ENVOYEE"))).toEqual({ emailButton: "Envoyer au client", emailPrimary: true, correctPrimary: false, noEmailText: "Pas encore envoyée au client." });
  });
  it("suivi 3b : refusée ou rejetée → « Corrigez-la » est l'action principale", () => {
    expect(emailActions(info("REFUSEE"))).toEqual({ emailButton: "Envoyer une copie par email", emailPrimary: false, correctPrimary: true, noEmailText: "Aucune copie envoyée par email." });
    expect(emailActions(info("REJETEE"))).toEqual({ emailButton: "Envoyer au client", emailPrimary: false, correctPrimary: true, noEmailText: "Pas encore envoyée au client." });
  });
  it("étiquette et couleur de chaque état", () => {
    expect(outgoingStatusText(info("EN_COURS"))).toEqual({ text: "Envoi en cours", tone: "pending" });
    expect(outgoingStatusText(info("A_VERIFIER"))).toEqual({ text: "Envoi à vérifier", tone: "pending" });
    expect(outgoingStatusText(info("DEPOSEE"))).toEqual({ text: "Déposée", tone: "ok" });
    expect(outgoingStatusText(info("RECUE"))).toEqual({ text: "Reçue par le client", tone: "ok" });
    expect(outgoingStatusText(info("APPROUVEE"))).toEqual({ text: "Approuvée par le client", tone: "ok" });
    expect(outgoingStatusText(info("REJETEE"))).toEqual({ text: "Rejetée par la plateforme", tone: "blocked" });
    expect(outgoingStatusText(info("REFUSEE"))).toEqual({ text: "Refusée par le client", tone: "blocked" });
    expect(outgoingStatusText(info("PAS_ENVOYEE"))).toEqual({ text: "Pas envoyée", tone: "pending" });
  });
  it("ligne de l'aperçu selon la vérification à blanc", () => {
    expect(routeLines({ route: "PLATEFORME", problems: [], outsideDirectory: false }, "Garage Rivière")).toEqual({ lines: ["Elle partira par la plateforme officielle à Garage Rivière."], tone: "ok", blocking: false });
    expect(routeLines({ route: "EMAIL", problems: [], outsideDirectory: true }, "X")).toEqual({ lines: ["Ce client ne reçoit pas encore par la plateforme : envoyez-la par email."], tone: "muted", blocking: false });
    expect(routeLines({ route: "EMAIL", problems: [], outsideDirectory: false }, "X")).toBeNull();
    expect(routeLines({ route: "A_VERIFIER", problems: [], outsideDirectory: false }, "X")).toEqual({ lines: ["Vérification impossible pour l'instant. Vous pouvez quand même émettre."], tone: "pending", blocking: false });
    expect(routeLines({ route: "PLATEFORME", problems: ["Les totaux de la facture ne tombent pas juste."], outsideDirectory: false }, "X")).toEqual({
      lines: ["La plateforme refuserait cette facture : les totaux de la facture ne tombent pas juste.", "Corrigez la facture avant de l'émettre."],
      tone: "blocked",
      blocking: true,
    });
  });
  it("un seul bandeau : son texte dit l'envoi quand la facture partira par la plateforme", () => {
    expect(issueBannerText("PLATEFORME")).toBe("Émission et envoi par la plateforme dans 5 s");
    expect(issueBannerText("A_VERIFIER")).toBe("Émission et envoi par la plateforme dans 5 s");
    expect(issueBannerText("EMAIL")).toBe("Émission programmée");
    expect(issueBannerText(null)).toBe("Émission programmée");
  });
  it("carte d'accueil : refus ou rejet", () => {
    expect(refusedCardTitle(["REFUSEE"])).toBe("1 facture refusée par un client");
    expect(refusedCardTitle(["REJETEE"])).toBe("1 facture rejetée par la plateforme");
    expect(refusedCardTitle(["REFUSEE", "REFUSEE"])).toBe("2 factures refusées par des clients");
    expect(refusedCardTitle(["REFUSEE", "REJETEE"])).toBe("2 factures refusées ou rejetées");
  });
  it("aucun mot technique dans les textes", () => {
    const all = [
      ...(["EN_COURS", "A_VERIFIER", "DEPOSEE", "RECUE", "APPROUVEE", "REJETEE", "REFUSEE", "PAS_ENVOYEE"] as const).map((l) => outgoingStatusText(info(l)).text),
      ...routeLines({ route: "PLATEFORME", problems: ["x"], outsideDirectory: false }, "Y")!.lines,
      ...routeLines({ route: "EMAIL", problems: [], outsideDirectory: true }, "Y")!.lines,
      issueBannerText("PLATEFORME"),
    ].join(" ");
    for (const w of FORBIDDEN_WORDS) expect(all.toLowerCase()).not.toContain(w.toLowerCase());
  });
});
