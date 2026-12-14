import { describe, expect, it } from "vitest";
import { activationBlockedText, amountText, connectionText, documentWord, primaryAction, reasonOptions, requestText, stateText } from "./einvoice-label.js";

describe("libellés des factures reçues (T2.4 étape 3a)", () => {
  it("états du branchement, en mots simples et avec leur couleur", () => {
    expect(connectionText("EN_VERIFICATION")).toEqual({ text: "Vérification de votre identité en cours", tone: "pending" });
    expect(connectionText("NON_INSCRIT")).toEqual({ text: "Branché, mais vos factures arrivent encore sur votre autre plateforme", tone: "pending" });
    expect(connectionText("ACTIF")).toEqual({ text: "Actif : vos factures fournisseurs arrivent ici", tone: "ok" });
    expect(connectionText("A_RECONNECTER")).toEqual({ text: "Accès expiré ou retiré : reconnectez-vous", tone: "pending" });
    expect(connectionText("DEBRANCHE").text).toBe("Débranché : Timbak ne lit plus vos factures fournisseurs");
    expect(connectionText("AUCUN").text).toBe("Pas encore activé");
  });
  it("pourquoi l'activation est impossible", () => {
    expect(activationBlockedText("SIRET_A_COMPLETER")).toBe("Vérifiez d'abord le SIRET de votre entreprise.");
    expect(activationBlockedText("INDISPONIBLE")).toBe("L'activation n'est pas disponible pour l'instant.");
    expect(activationBlockedText("SIRET_CHANGE")).toBe("Le SIRET de votre entreprise a changé depuis l'activation. Contactez-nous pour brancher le nouveau.");
    expect(activationBlockedText(null)).toBeNull();
  });
  it("états d'une facture reçue", () => {
    expect(stateText("A_REGARDER")).toEqual({ text: "À regarder", tone: "pending" });
    expect(stateText("VALIDEE")).toEqual({ text: "Validée", tone: "ok" });
    expect(stateText("PAYEE")).toEqual({ text: "Payée", tone: "ok" });
    expect(stateText("REFUSEE")).toEqual({ text: "Refusée", tone: "muted" });
    expect(stateText("ANCIENNE")).toEqual({ text: "Reçue avant l'activation", tone: "muted" });
  });
  it("motifs de refus : les 4 motifs officiels, sans « Autre »", () => {
    expect(reasonOptions().map((r) => r.label)).toEqual(["Le montant est faux", "Le taux de TVA est faux", "Je l'ai déjà reçue", "Je n'ai rien commandé"]);
    expect(reasonOptions().map((r) => r.value)).toEqual(["MONTANT_FAUX", "TVA_FAUSSE", "DEJA_RECUE", "PAS_COMMANDE"]);
  });
  it("avoir : mot « Avoir » et montant négatif ; montants illisibles → « Montants à vérifier »", () => {
    expect(documentWord(true)).toBe("Avoir");
    expect(documentWord(false)).toBe("Facture");
    expect(amountText({ totalTtcCents: -12_000, amountsToCheck: false })).toBe("-120,00 €");
    expect(amountText({ totalTtcCents: 125_400, amountsToCheck: false })).toBe("1 254,00 €");
    expect(amountText({ totalTtcCents: null, amountsToCheck: true })).toBe("Montants à vérifier");
    expect(amountText({ totalTtcCents: 125_400, amountsToCheck: true })).toBe("1 254,00 € (montants à vérifier)");
  });
  it("un seul bouton principal selon l'état ; aucun pendant un envoi", () => {
    expect(primaryAction("A_REGARDER", null)).toBe("VALIDEE");
    expect(primaryAction("ANCIENNE", null)).toBe("VALIDEE");
    expect(primaryAction("VALIDEE", null)).toBe("PAYEE");
    expect(primaryAction("PAYEE", null)).toBeNull();
    expect(primaryAction("REFUSEE", null)).toBeNull();
    expect(primaryAction("A_REGARDER", "EN_ATTENTE")).toBeNull();
    expect(primaryAction("A_REGARDER", "INCERTAINE")).toBeNull();
    expect(primaryAction("A_REGARDER", "REFUSEE_PAR_PLATEFORME")).toBe("VALIDEE");
  });
  it("suivi de l'envoi", () => {
    expect(requestText({ kind: "VALIDEE", state: "EN_ATTENTE" })).toBe("Envoi en cours…");
    expect(requestText({ kind: "REFUSEE", state: "INCERTAINE" })).toBe("Envoi à vérifier : Timbak ne sait pas encore si le refus est bien parti. Actualisez dans quelques minutes.");
    expect(requestText({ kind: "PAYEE", state: "REFUSEE_PAR_PLATEFORME" })).toBe("Pas envoyé : la plateforme officielle n'a pas accepté « Je l'ai payée ». Réessayez.");
    expect(requestText({ kind: "VALIDEE", state: "ENVOYEE" })).toBeNull();
    expect(requestText({ kind: "VALIDEE", state: "ANNULEE" })).toBeNull();
    expect(requestText(null)).toBeNull();
  });
});
