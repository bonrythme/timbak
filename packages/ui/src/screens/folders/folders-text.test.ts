import { describe, expect, it } from "vitest";
import { FOLDER_TEXT, photoTargets, filedPhotoText, aiLabel, signedPieceText, fileSourceLabel, folderErrorText, folderStateLabel, pieceStatusLabel } from "./folders-text.js";

const FORBIDDEN = /\b(OCR|Factur-X|XFA|DSP2|BIC|RLS|EBE|BFR|SIG|LLM|IA|transcription|conforme|token|jeton|hash|empreinte|HMAC)\b/i;

describe("textes des dossiers administratifs", () => {
  it("avis de l'assistant en mots simples, jamais une décision", () => {
    expect(aiLabel({ aiStatus: "FAITE", aiVerdict: "OK" })).toEqual({ text: "Semble bon", tone: "ok" });
    expect(aiLabel({ aiStatus: "FAITE", aiVerdict: "A_VERIFIER" })).toEqual({ text: "À vérifier", tone: "pending" });
    expect(aiLabel({ aiStatus: "FAITE", aiVerdict: "ILLISIBLE" })).toEqual({ text: "Peu lisible", tone: "pending" });
    expect(aiLabel({ aiStatus: "A_FAIRE", aiVerdict: null }).text).toBe("Avis en préparation…");
    expect(aiLabel({ aiStatus: "EN_COURS", aiVerdict: null }).text).toBe("Avis en préparation…");
    expect(aiLabel({ aiStatus: "SAUTEE", aiVerdict: null }).text).toBe("À vérifier par vous");
    expect(aiLabel({ aiStatus: "ECHEC", aiVerdict: null }).text).toBe("À vérifier par vous");
  });

  it("états des pièces et des dossiers en mots, ambre pour ce qui attend, vert pour l'accepté", () => {
    expect(pieceStatusLabel("A_DEPOSER")).toEqual({ text: "À déposer", tone: "neutral" });
    expect(pieceStatusLabel("RECUE")).toEqual({ text: "Reçue, à vérifier", tone: "pending" });
    expect(pieceStatusLabel("A_REFAIRE")).toEqual({ text: "À refaire", tone: "pending" });
    expect(pieceStatusLabel("ACCEPTEE")).toEqual({ text: "Acceptée", tone: "ok" });
    expect(folderStateLabel("A_COMPLETER")).toEqual({ text: "À compléter", tone: "neutral" });
    expect(folderStateLabel("A_VERIFIER")).toEqual({ text: "À vérifier", tone: "pending" });
    expect(folderStateLabel("COMPLET")).toEqual({ text: "Complet", tone: "ok" });
  });

  it("refus du serveur : message simple, lien vers l'entreprise si l'identité manque", () => {
    expect(folderErrorText("IDENTITE_MANQUANTE")).toBe("Complétez d'abord la raison sociale et le SIRET de votre entreprise : ils apparaissent sur la page de votre client.");
    expect(folderErrorText("LIEN_INDISPONIBLE")).toBe("Le lien de dépôt n'est pas encore activé.");
    expect(folderErrorText("LIEN_EXPIRE")).toBe("Ce lien n'est plus valable : créez un nouveau lien.");
    expect(folderErrorText("LIEN_A_REFAIRE")).toBe("Ce lien n'est plus valable : créez un nouveau lien.");
    expect(folderErrorText("DEJA_RECONTROLE")).toBe("Ce fichier a déjà été recontrôlé une fois.");
    expect(folderErrorText("LIEN_MANQUANT")).toBe("Gardez « [lien du dossier] » une seule fois dans le message : il sera remplacé par le lien.");
    expect(folderErrorText("FICHIER_NOUVEAU")).toBe("Un nouveau fichier vient d'arriver : regardez-le avant d'accepter.");
    expect(folderErrorText("PIECE_ACCEPTEE")).toBe("Cette pièce est acceptée : faites-la refaire d'abord pour effacer ses fichiers.");
    expect(folderErrorText("INCONNU")).toBeNull();
  });

  it("retirer une pièce et refaire le lien demandent une confirmation ; pièces retirées visibles (revue Fable)", () => {
    expect(FOLDER_TEXT.removeConfirm).toBe("Retirer cette pièce du dossier ? Votre client ne la verra plus. Ses fichiers restent gardés ici.");
    expect(FOLDER_TEXT.newLinkConfirm).toBe("Créer un nouveau lien ? L'ancien lien ne marchera plus.");
    expect(FOLDER_TEXT.removedPieces).toBe("Pièces retirées");
    expect(FOLDER_TEXT.resendLink).toBe("Renvoyer le lien par email");
    // Ajout de Nicolas (PR 2b) : couper le lien sans ranger le dossier.
    expect(FOLDER_TEXT.revokeLink).toBe("Couper le lien");
    expect(FOLDER_TEXT.revokeConfirm).toBe("Couper le lien ? Votre client ne pourra plus déposer. Le dossier reste ouvert.");
    expect(FOLDER_TEXT.revokeYes).toBe("Oui, couper le lien");
  });

  it("signer une pièce : où est allée la version signée (tâche 12)", () => {
    expect(FOLDER_TEXT.signPiece).toBe("Signer ce document");
    expect(signedPieceText("AJOUTE")).toBe("Document signé : la version signée est dans la pièce.");
    expect(signedPieceText("PAS_DE_PLACE")).toBe("Pas de place dans le dossier : le document signé est dans « Documents signés ».");
    expect(signedPieceText("DOSSIER_RANGE")).toBe("Dossier rangé : le document signé est dans « Documents signés ».");
    expect(signedPieceText("PIECE_RETIREE")).toBe("Pièce retirée du dossier : le document signé est dans « Documents signés ».");
    expect(signedPieceText(undefined)).toBe("Document signé.");
  });

  it("aucun mot technique interdit", () => {
    const codes = ["IDENTITE_MANQUANTE", "LIEN_INDISPONIBLE", "LIEN_EXPIRE", "LIEN_A_REFAIRE", "PAS_DE_LIEN", "DEJA_RECONTROLE", "EN_COURS", "FICHIER_EFFACE", "DOSSIER_RANGE", "RIEN_A_DEMANDER", "ENVOI_EN_COURS", "LIEN_MANQUANT", "TROP_DE_PIECES", "DEJA_DECIDEE", "RIEN_A_ACCEPTER", "FICHIER_NOUVEAU", "PIECE_ACCEPTEE"];
    const all = [
      ...Object.values(FOLDER_TEXT),
      ...codes.map((c) => folderErrorText(c) ?? ""),
      ...(["CLIENT", "TERRAIN", "SIGNATURE", "DIRIGEANT"] as const).map(fileSourceLabel),
    ];
    for (const t of all) expect(t).not.toMatch(FORBIDDEN);
    expect(Object.values(FOLDER_TEXT).join(" ")).not.toMatch(/Dossiers? primes?/i);
  });

  it("photo du terrain : seules les pièces ouvertes qui prennent une photo, dans un dossier pas rangé", () => {
    const piece = (id: string, accept: "PHOTO" | "PDF" | "LES_DEUX", status: "A_DEPOSER" | "RECUE" | "A_REFAIRE" | "ACCEPTEE" | "RETIREE") => ({ id, label: `P${id}`, accept, status });
    const folders = [
      { id: "f1", title: "Pose", archived: false, pieces: [piece("1", "PHOTO", "A_DEPOSER"), piece("2", "PDF", "A_DEPOSER"), piece("3", "LES_DEUX", "RECUE"), piece("4", "PHOTO", "ACCEPTEE"), piece("5", "PHOTO", "RETIREE"), piece("6", "LES_DEUX", "A_REFAIRE")] },
      { id: "f2", title: "Ancien", archived: true, pieces: [piece("7", "PHOTO", "A_DEPOSER")] },
    ];
    expect(photoTargets(folders).map((t) => t.pieceId)).toEqual(["1", "3", "6"]);
    expect(photoTargets(folders)[0]).toEqual({ folderId: "f1", folderTitle: "Pose", pieceId: "1", label: "P1" });
    expect(signedPieceText("FICHIER_REMPLACE")).toBe("La pièce a changé depuis (refaite ou remplacée) : le document signé est dans « Documents signés ».");
    expect(filedPhotoText("Photo après travaux")).toBe("Photo rangée dans « Photo après travaux ».");
    expect(folderErrorText("PAS_UNE_PHOTO")).toBe("Seule une photo peut être rangée dans le dossier.");
    expect(folderErrorText("EFFACEE")).toBe("Cette photo a été effacée.");
  });
});
