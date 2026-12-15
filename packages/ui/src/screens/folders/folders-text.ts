import type { AiStatus, AiVerdict, FileSource, FolderState, PieceAccept, PieceCheck, PieceStatus } from "@timbak/shared";

/** Textes des dossiers administratifs (T3.3 étape 2, ADR-042) : simples, sans terme technique. */
type Tone = "ok" | "pending" | "neutral";

export const FOLDER_TEXT = {
  listTitle: "Dossiers administratifs",
  empty: "Aucun dossier pour l'instant. Un dossier s'ouvre seul quand votre client accepte un devis lié à une liste de pièces, ou à la main.",
  open: "Ouvrir un dossier",
  openTitle: "Nouveau dossier",
  client: "Client",
  chooseClient: "Choisir un client",
  lists: "Pièces à demander",
  noLists: "Préparez d'abord une liste de pièces.",
  titleLabel: "Titre du dossier (visible par votre client)",
  titleHelp: "Laissé vide : le nom de la liste.",
  create: "Ouvrir le dossier",
  showArchived: "Voir les dossiers rangés",
  showCurrent: "Voir les dossiers en cours",
  myLists: "Mes listes de pièces",
  back: "Retour",
  backHome: "Retour à l'accueil",
  backToFolder: "Retour au dossier",
  loading: "Chargement…",
  // Listes de pièces
  listsTitle: "Mes listes de pièces",
  listsEmpty: "Aucune liste pour l'instant. Partez d'un exemple ou créez la vôtre.",
  example: "Exemple à adapter",
  useExample: "Partir de cet exemple",
  newList: "Nouvelle liste",
  editList: "Modifier la liste",
  listName: "Nom de la liste",
  pieceLabel: "Pièce",
  pieceInstructions: "Consigne pour le client (facultatif)",
  accept: "Format accepté",
  checks: "À vérifier sur la pièce",
  addPiece: "Ajouter une pièce",
  removePiece: "Retirer",
  linkedItems: "Prestations liées : le dossier s'ouvre seul quand un devis qui en contient une est accepté.",
  save: "Enregistrer",
  saved: "Liste enregistrée.",
  archiveList: "Retirer la liste",
  listArchived: "Liste retirée : les dossiers déjà ouverts ne changent pas.",
  // Fiche dossier
  pieces: "Pièces demandées",
  sendLink: "Envoyer le lien au client",
  copyLink: "Copier le lien",
  copied: "Lien copié : vous pouvez le coller dans un SMS.",
  newLink: "Nouveau lien",
  newLinkConfirm: "Créer un nouveau lien ? L'ancien lien ne marchera plus.",
  newLinkYes: "Oui, nouveau lien",
  resendLink: "Renvoyer le lien par email",
  removedPieces: "Pièces retirées",
  newLinkDone: "Nouveau lien créé : l'ancien ne marche plus.",
  revokeLink: "Couper le lien",
  revokeConfirm: "Couper le lien ? Votre client ne pourra plus déposer. Le dossier reste ouvert.",
  revokeYes: "Oui, couper le lien",
  linkRevoked: "Lien coupé : votre client ne peut plus déposer.",
  linkUntil: "Lien valable jusqu'au",
  noLink: "Pas encore de lien pour votre client.",
  addFolderPiece: "Ajouter une pièce",
  downloadZip: "Télécharger le dossier",
  zipDone: "Dossier téléchargé : les pièces et un récapitulatif.",
  archive: "Ranger",
  archiveConfirm: "Ranger ce dossier ? Le lien sera coupé et les rappels s'arrêteront.",
  archiveYes: "Oui, ranger",
  archived: "Dossier rangé.",
  archivedNotice: "Ce dossier est rangé : le lien est coupé.",
  quoteCancelled: "Le devis lié à ce dossier est annulé. Vous pouvez ranger le dossier.",
  complete: "Toutes les pièces sont acceptées.",
  firstShared: "Lien partagé le",
  noEmail: "Votre client n'a pas d'adresse email : ajoutez-la à l'envoi, ou copiez le lien pour un SMS.",
  // Pièce
  files: "Fichiers reçus",
  noFile: "Rien reçu pour l'instant.",
  acceptPiece: "Accepter",
  accepted: "Pièce acceptée.",
  redo: "Faire refaire",
  redoReason: "Ce qu'il faut refaire (votre client le verra)",
  redoSend: "Demander à refaire",
  redone: "Votre client verra « À refaire » et votre explication.",
  recheck: "Recontrôler",
  rechecked: "Nouvel avis demandé.",
  erase: "Effacer ce fichier",
  eraseConfirm: "Effacer ce fichier pour de bon ? Il ne pourra pas être retrouvé. La trace de l'effacement est gardée.",
  eraseYes: "Oui, effacer",
  erased: "Fichier effacé.",
  erasedFile: "Fichier effacé",
  setAside: "Mis de côté",
  download: "Télécharger",
  signPiece: "Signer ce document",
  removeFromFolder: "Retirer cette pièce du dossier",
  removed: "Pièce retirée du dossier.",
  removeConfirm: "Retirer cette pièce du dossier ? Votre client ne la verra plus. Ses fichiers restent gardés ici.",
  removeYes: "Oui, retirer",
  aiNote: "Simple avis automatique : c'est vous qui décidez.",
  previewError: "Impossible d'afficher ce fichier.",
  previous: "Fichier précédent",
  next: "Fichier suivant",
  // Envoi du lien
  sendTitle: "Envoyer le lien au client",
  sendTo: "Pour",
  subject: "Objet",
  message: "Message",
  linkMark: "[lien du dossier]",
  linkMarkHelp: "« [lien du dossier] » sera remplacé par le lien de votre client.",
  piecesAsked: "Pièces demandées",
  saveOnClient: "Enregistrer cette adresse sur la fiche du client",
  send: "Envoyer",
  sendScheduled: "Envoi du lien programmé",
  completeCompany: "Compléter mon entreprise",
} as const;

export const ACCEPT_LABEL: Record<PieceAccept, string> = { PHOTO: "Photo", PDF: "PDF", LES_DEUX: "Photo ou PDF" };
export const CHECK_LABEL: Record<PieceCheck, string> = { LISIBLE: "Lisible", DATE_VISIBLE: "Date visible", ADRESSE_VISIBLE: "Adresse visible" };

const PIECE_STATUS: Record<PieceStatus, { text: string; tone: Tone }> = {
  A_DEPOSER: { text: "À déposer", tone: "neutral" },
  RECUE: { text: "Reçue, à vérifier", tone: "pending" },
  A_REFAIRE: { text: "À refaire", tone: "pending" },
  ACCEPTEE: { text: "Acceptée", tone: "ok" },
  RETIREE: { text: "Retirée", tone: "neutral" },
};
export const pieceStatusLabel = (s: PieceStatus) => PIECE_STATUS[s];

const FOLDER_STATE: Record<FolderState, { text: string; tone: Tone }> = {
  A_COMPLETER: { text: "À compléter", tone: "neutral" },
  A_VERIFIER: { text: "À vérifier", tone: "pending" },
  COMPLET: { text: "Complet", tone: "ok" },
};
export const folderStateLabel = (s: FolderState) => FOLDER_STATE[s];

/** Avis de l'assistant : « Semble bon » / « À vérifier » / « Peu lisible » ; sans avis, c'est au dirigeant de regarder. */
export function aiLabel(f: { aiStatus: AiStatus; aiVerdict: AiVerdict | null }): { text: string; tone: Tone } {
  if (f.aiStatus === "FAITE" && f.aiVerdict === "OK") return { text: "Semble bon", tone: "ok" };
  if (f.aiStatus === "FAITE" && f.aiVerdict === "ILLISIBLE") return { text: "Peu lisible", tone: "pending" };
  if (f.aiStatus === "FAITE") return { text: "À vérifier", tone: "pending" };
  if (f.aiStatus === "A_FAIRE" || f.aiStatus === "EN_COURS") return { text: "Avis en préparation…", tone: "neutral" };
  return { text: "À vérifier par vous", tone: "neutral" };
}

const SOURCE: Record<FileSource, string> = { CLIENT: "Déposé par le client", TERRAIN: "Photo du terrain", SIGNATURE: "Signée par vous", DIRIGEANT: "Ajouté par vous" };
export const fileSourceLabel = (s: FileSource) => SOURCE[s];

const EXPIRED = "Ce lien n'est plus valable : créez un nouveau lien.";
const ERRORS: Record<string, string> = {
  IDENTITE_MANQUANTE: "Complétez d'abord la raison sociale et le SIRET de votre entreprise : ils apparaissent sur la page de votre client.",
  LIEN_INDISPONIBLE: "Le lien de dépôt n'est pas encore activé.",
  LIEN_EXPIRE: EXPIRED,
  LIEN_A_REFAIRE: EXPIRED,
  PAS_DE_LIEN: "Pas encore de lien : envoyez-le d'abord à votre client.",
  DEJA_RECONTROLE: "Ce fichier a déjà été recontrôlé une fois.",
  EN_COURS: "Un avis est déjà en préparation pour ce fichier.",
  FICHIER_EFFACE: "Ce fichier a été effacé.",
  DOSSIER_RANGE: "Ce dossier est rangé.",
  RIEN_A_DEMANDER: "Toutes les pièces sont déjà reçues ou acceptées : rien à demander.",
  ENVOI_EN_COURS: "Un envoi du lien est déjà en cours. Attendez qu'il soit parti.",
  LIEN_MANQUANT: "Gardez « [lien du dossier] » une seule fois dans le message : il sera remplacé par le lien.",
  TROP_DE_PIECES: "30 pièces au plus par dossier.",
  DEJA_DECIDEE: "Cette pièce a déjà été tranchée. Rechargez le dossier.",
  FICHIER_NOUVEAU: "Un nouveau fichier vient d'arriver : regardez-le avant d'accepter.",
  PIECE_ACCEPTEE: "Cette pièce est acceptée : faites-la refaire d'abord pour effacer ses fichiers.",
  RIEN_A_ACCEPTER: "Rien à accepter : aucun fichier reçu pour cette pièce.",
  LISTE_INTROUVABLE: "Cette liste de pièces n'existe plus.",
  CLIENT_INTROUVABLE: "Ce client n'existe plus.",
  PAS_DIRIGEANT: "Seul le dirigeant peut faire ceci.",
  PAS_UNE_PHOTO: "Seule une photo peut être rangée dans le dossier.",
  EFFACEE: "Cette photo a été effacée.",
  FICHIER_REMPLACE: "Ce fichier a été remplacé : signez le plus récent.",
};
/** Message d'un refus du serveur pour les dossiers, `null` si le code n'est pas propre aux dossiers. */
export const folderErrorText = (code: string): string | null => ERRORS[code] ?? null;

const SIGNED_ELSEWHERE = "le document signé est dans « Documents signés ».";
const SIGNED: Record<string, string> = {
  AJOUTE: "Document signé : la version signée est dans la pièce.",
  PAS_DE_PLACE: `Pas de place dans le dossier : ${SIGNED_ELSEWHERE}`,
  DOSSIER_RANGE: `Dossier rangé : ${SIGNED_ELSEWHERE}`,
  PIECE_RETIREE: `Pièce retirée du dossier : ${SIGNED_ELSEWHERE}`,
  FICHIER_REMPLACE: `La pièce a changé depuis (refaite ou remplacée) : ${SIGNED_ELSEWHERE}`,
};
/** Message après la signature d'une pièce : où se trouve la version signée. */
export const signedPieceText = (outcome: string | undefined): string => (outcome ? (SIGNED[outcome] ?? "Document signé.") : "Document signé.");

/** Pièces où ranger une photo du terrain : dossier pas rangé, pièce encore ouverte qui accepte une photo. */
export function photoTargets(
  folders: { id: string; title: string; archived: boolean; pieces: { id: string; label: string; accept: PieceAccept; status: PieceStatus }[] }[],
): { folderId: string; folderTitle: string; pieceId: string; label: string }[] {
  return folders
    .filter((f) => !f.archived)
    .flatMap((f) =>
      f.pieces
        .filter((p) => p.accept !== "PDF" && p.status !== "ACCEPTEE" && p.status !== "RETIREE")
        .map((p) => ({ folderId: f.id, folderTitle: f.title, pieceId: p.id, label: p.label })),
    );
}
/** Confirmation après le rangement d'une photo du terrain. */
export const filedPhotoText = (label: string) => `Photo rangée dans « ${label} ».`;
