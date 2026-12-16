import type { ExternalDocState, ImportRefusal } from "@timbak/shared";
import { frDateIn, frTimeIn } from "../quotes/quote-label.js";

/** Textes des documents à signer (T3.3 étape 1) : simples, sans terme technique. */
export const DOC_TEXT = {
  listTitle: "Documents signés",
  home: "Signer un document",
  choose: "Choisir un PDF",
  chooseHelp: "Un PDF de 10 Mo et 50 pages au plus. Le fichier d'origine n'est jamais modifié.",
  nameLabel: "Nom du document",
  clientLabel: "Client (facultatif)",
  noClient: "Aucun client",
  importing: "Import en cours…",
  empty: "Aucun document pour l'instant.",
  search: "Rechercher par nom",
  archive: "Ranger",
  archived: "Document rangé.",
  showArchived: "Voir les documents rangés",
  showCurrent: "Voir les documents en cours",
  placeHelp: "Touchez ou cliquez l'endroit où poser votre signature. Vous pouvez la déplacer avant de signer.",
  placeHelpDone: "Touchez ailleurs pour déplacer le bloc.",
  size: "Taille",
  kindFull: "Signature, tampon et date",
  kindInitials: "Signature seule",
  paraphAll: "Parapher toutes les pages",
  removeBlock: "Retirer le bloc de cette page",
  page: "Page",
  previous: "Page précédente",
  next: "Page suivante",
  sign: "Signer",
  signing: "Signature en cours…",
  undo: "Signature programmée",
  cancelled: "Signature annulée : rien n'a été posé.",
  leftCancelled: "Vous avez quitté l'écran : la signature n'a pas été posée.",
  flatten: "Les champs remplis seront figés.",
  priorSignature: "Ce document porte déjà une signature électronique. La vôtre la rendra invérifiable : l'original reste intact et téléchargeable.",
  signAnyway: "Signer quand même",
  back: "Retour",
  noSignature: "Enregistrez d'abord votre signature : elle sera posée sur le document.",
  saveSignature: "Enregistrer ma signature",
  noIdentity: "Complétez d'abord le nom et l'adresse de votre entreprise : ils figurent sur votre tampon.",
  completeIdentity: "Compléter mon entreprise",
  signedTitle: "Document signé",
  done: "Document signé. L'original est gardé tel quel.",
  send: "Envoyer par email",
  download: "Télécharger",
  signElsewhere: "Signer à un autre endroit",
  restart: "Recommencer depuis l'original",
  history: "Versions",
  loading: "Chargement…",
  pageError: "Impossible d'afficher cette page.",
  sendTitle: "Envoyer le document",
  sendTo: "Pour",
  subject: "Objet",
  message: "Message",
  attachment: "Pièce jointe",
  saveOnClient: "Enregistrer cette adresse sur la fiche du client",
  sendScheduled: "Envoi du document programmé",
  backToDocument: "Retour au document",
  maxBlocks: "50 blocs au plus par signature.",
} as const;

export function docStateLabel(s: ExternalDocState): string {
  return s === "IMPORTE" ? "Importé" : s === "SIGNE" ? "Signé" : "Envoyé";
}

export function importRefusalText(r: ImportRefusal | "PLACE_PLEINE" | "CLIENT_INTROUVABLE"): string {
  switch (r) {
    case "PAS_UN_PDF":
      return "Ce fichier n'est pas un PDF.";
    case "PDF_ILLISIBLE":
      return "Ce PDF est abîmé ou illisible.";
    case "PDF_PROTEGE":
      return "Ce PDF est protégé : demandez une version non protégée.";
    case "FORMULAIRE_DYNAMIQUE":
      return "Ce formulaire ne peut pas être signé ici : enregistrez-le d'abord en PDF classique (Imprimer → PDF).";
    case "TROP_DE_PAGES":
      return "Ce document a plus de 50 pages.";
    case "TROP_GROS":
      return "Ce fichier dépasse 10 Mo.";
    case "PLACE_PLEINE":
      return "Place pleine : rangez des documents ou contactez-nous.";
    case "CLIENT_INTROUVABLE":
      return "Ce client n'existe plus. Choisissez-en un autre.";
  }
}

export function signErrorText(code: string): string {
  switch (code) {
    case "DOCUMENT_CHANGE":
      return "Ce document a changé entre-temps (autre fenêtre ?). Rien n'a été signé : vérifiez la dernière version.";
    case "TROP_DE_VERSIONS":
      return "Ce document a déjà 20 versions. Importez-le à nouveau pour le signer.";
    case "PLACE_PLEINE":
      return "Place pleine : rangez des documents ou contactez-nous.";
    case "SIGNATURE_MANQUANTE":
      return DOC_TEXT.noSignature;
    case "IDENTITE_MANQUANTE":
      return DOC_TEXT.noIdentity;
    case "FICHIER_PURGE":
      return "Ce fichier n'est plus conservé.";
    case "PAGE_INCONNUE":
      return "Une des pages choisies n'existe pas dans ce document.";
    default:
      return "La signature n'a pas pu être posée. Réessayez dans un moment.";
  }
}

export function versionLabel(v: { seq: number; placementCount: number; signedAt: string | null }, timeZone: string): string {
  if (v.seq === 0) return "Original";
  const when = v.signedAt ? `${frDateIn(v.signedAt, timeZone)} à ${frTimeIn(v.signedAt, timeZone)}` : "";
  return `Version ${v.seq} · ${v.placementCount} bloc${v.placementCount > 1 ? "s" : ""}${when ? ` · ${when}` : ""}`;
}
