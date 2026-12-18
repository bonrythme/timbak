import { dayText, slotText, type LightDetail, type WishedKind } from "@timbak/shared";
import type { Tone } from "../catalog/stock-label.js";

/* Textes de l'écran « Demandes » (T4.1 étape 2, ADR-045) : sans mot technique, jamais de rouge (« À préciser » est ambre). */
export const REQUEST_TEXT = {
  listTitle: "Demandes",
  empty: "Aucune demande pour l'instant. Partagez votre lien de demande ou collez un email reçu.",
  emptyShell: "Aucune demande pour l'instant. Trois façons d'en recevoir :",
  pasteCard: "Copiez le texte d'un email reçu : il est lu et rangé ici.",
  linkCard: "Un lien à partager : vos clients y décrivent leur besoin.",
  inboundCard: "Transférez l'email d'un client : il arrive ici, prêt à être lu.",
  ignoredTitle: "Demandes ignorées",
  showIgnored: "Voir les demandes ignorées",
  showCurrent: "Voir les demandes en cours",
  spam: "Probablement indésirables",
  paste: "Coller un email",
  pasteLabel: "Texte de l'email reçu",
  pasteSubmit: "Lire ce texte",
  pasteHint: "Copiez le texte de l'email de votre client, puis collez-le ici. Rien n'est envoyé.",
  myLink: "Mon lien de demande",
  noName: "Sans nom",
  backHome: "Retour à l'accueil",
  back: "Retour",
  written: "Ce que le client a écrit",
  understood: "Ce que Timbak a compris",
  contact: "Coordonnées",
  toCheck: "à vérifier",
  checkContact: "Vérifier les coordonnées",
  saveContact: "Enregistrer les coordonnées",
  wished: "Pour quand",
  prepareQuote: "Préparer le devis",
  openQuote: "Ouvrir le devis",
  readWithAssistant: "Lire avec l'assistant",
  createClient: "Créer le client",
  ignore: "Ignorer",
  reopen: "Rouvrir",
  reading: "Timbak lit la demande…",
  readYourself: "Timbak n'a pas lu cette demande. Lisez-la vous-même, ou demandez à l'assistant.",
  question: "Question à poser au client",
  attachments: (n: number) => (n === 1 ? "1 pièce jointe, restée dans votre messagerie" : `${n} pièces jointes, restées dans votre messagerie`),
  linkTitle: "Mon lien de demande",
  linkIntro: "Vos clients décrivent leur besoin sur une page à votre nom. Timbak prépare la suite ; rien ne part sans vous.",
  linkHint: "Partagez-le sur votre site, par SMS ou WhatsApp. Dans votre catalogue, cochez « Visible sur mon lien de demande » pour les articles à proposer.",
  linkUnavailable: "Pas encore disponible.",
  activate: "Activer mon lien",
  copy: "Copier le lien",
  copied: "Lien copié.",
  renew: "Nouveau lien",
  revoke: "Couper le lien",
  renewConfirm: "L'ancien lien ne marchera plus : il faudra partager le nouveau. Continuer ?",
  revokeConfirm: "La page n'acceptera plus de demandes. Continuer ?",
  yesRenew: "Oui, nouveau lien",
  yesRevoke: "Oui, couper le lien",
  cancel: "Annuler",
  completeCompany: "Compléter mon entreprise",
  reply: "Répondre au client",
  ask: "Poser la question",
  call: (phone: string) => `Appeler ${phone}`,
  checkEmail: "Vérifiez l'email du client avant de lui répondre.",
  replyTitle: "Réponse au client",
  replyTo: "Pour",
  replySlot: "Créneau proposé",
  replySubject: "Objet",
  replyText: "Texte",
  replyHint: "Relisez et retouchez le texte si besoin. Il passera ensuite dans « À valider » : rien ne part sans votre accord.",
  replySubmit: "Mettre à valider",
  slotTaken: "Ce créneau vient d'être pris.",
  slotTakenNext: (slot: string) => `Ce créneau vient d'être pris. Nouveau créneau proposé : ${slot}. Le texte a été réécrit, relisez-le.`,
  nextSlot: "Proposer le créneau suivant",
  myInbound: "Mon adresse de transfert",
  inboundTitle: "Mon adresse de transfert",
  inboundIntro: "Transférez à cette adresse un email reçu d'un client : il arrive dans vos demandes, prêt à être lu. Rien ne part sans vous.",
  inboundSteps: [
    "Ouvrez l'email du client dans votre messagerie.",
    "Choisissez « Transférer ».",
    "Mettez cette adresse comme destinataire, puis envoyez.",
  ],
  inboundCreate: "Créer mon adresse",
  inboundRenew: "Nouvelle adresse",
  inboundRevoke: "Couper l'adresse",
  inboundRenewConfirm: "L'ancienne adresse ne marchera plus. Continuer ?",
  inboundRevokeConfirm: "Plus aucun email ne sera reçu à cette adresse. Continuer ?",
  yesRenewInbound: "Oui, nouvelle adresse",
  yesRevokeInbound: "Oui, couper l'adresse",
  inboundUnavailable: "Pas encore disponible.",
  inboundSenders: "Emails autorisés à transférer",
  inboundSendersHint: "Votre email de connexion est toujours accepté. Ajoutez jusqu'à 3 autres adresses (par exemple votre adresse pro). Les emails venus d'ailleurs sont écartés.",
  inboundSenderLabel: (n: number) => `Adresse autorisée ${n}`,
  inboundSaveSenders: "Enregistrer les adresses",
  inboundPerDay: "30 emails par jour au plus. Les pièces jointes restent dans votre messagerie.",
} as const;

export function requestBadge(r: { readingState: string; light: string | null }): { text: string; tone: Tone } {
  if (r.readingState === "INDESIRABLE") return { text: "Probablement indésirable", tone: "neutral" };
  if (r.readingState === "A_LIRE_VOUS_MEME") return { text: "À lire vous-même", tone: "pending" };
  if (r.light === "VERT") return { text: "Prête", tone: "ok" };
  if (r.light === "ORANGE") return { text: "Avec délai", tone: "pending" };
  if (r.light === "ROUGE") return { text: "À préciser", tone: "pending" };
  return { text: "Lecture en cours", tone: "neutral" };
}

export function lightSentence(light: string | null, d: LightDetail | null): string | null {
  if (!light || !d) return null;
  const proposed = d.slot ? ` · créneau proposé ${slotText(d.slot)}` : "";
  const missing = d.missing.length ? ` : ${d.missing.join(", ")}` : "";
  if (light === "VERT") return `Devis prêt à préparer${proposed}`;
  if (light === "ORANGE") {
    if (d.reason === "STOCK") return d.restockKnown ? `À commander${missing}${proposed}` : `À commander, délai inconnu${missing}`;
    if (d.reason === "PLANNING") return d.slot ? `Pas de place dans la période demandée · premier créneau libre ${slotText(d.slot)}` : "Pas de place dans les 4 prochains mois";
    return "Indiquez vos jours et horaires dans les réglages du planning pour proposer un créneau";
  }
  if (d.reason === "NON_RELIE") return "Une partie de la demande ne correspond à rien dans votre catalogue";
  if (d.reason === "QUANTITE") return "Quantité à préciser";
  if (d.reason === "VIDE") return "Rien de précis n'est demandé";
  return "Demande à préciser";
}

export function wishedText(w: { kind: WishedKind; date: string | null }): string {
  if (w.kind === "SEMAINE") return "Cette semaine";
  if (w.kind === "MOIS") return "Ce mois-ci";
  if (w.kind === "DATE" && w.date) return `Le ${dayText(w.date)}`;
  return "Dès que possible";
}

export const SOURCE_TEXT: Record<string, string> = { LIEN: "Par votre lien de demande", EMAIL: "Email transféré", COLLE: "Email collé" };

const ERRORS: Record<string, string> = {
  IDENTITE_MANQUANTE: "Complétez d'abord la raison sociale et le SIRET de votre entreprise : ils apparaissent sur la page de votre lien.",
  LIEN_INDISPONIBLE: "Le lien de demande n'est pas encore disponible.",
  A_PRECISER: "Cette demande est à préciser avant de préparer un devis.",
  A_LIRE: "Timbak n'a pas encore lu cette demande.",
  COORDONNEES_A_CONFIRMER: "Vérifiez d'abord les coordonnées du client.",
  COORDONNEES_INCOMPLETES: "Coordonnées incomplètes : vérifiez le nom, l'email et le téléphone.",
  ASSISTANT_INDISPONIBLE: "L'assistant n'est pas disponible pour l'instant. Réessayez plus tard.",
  LECTURE_EN_COURS: "Timbak lit déjà cette demande.",
  DEJA_LUE: "Cette demande est déjà lue.",
  ETAT_CHANGE: "Cette demande a changé entre-temps. Rechargez la page.",
  EMAIL_A_CONFIRMER: "Vérifiez l'email du client avant de lui répondre.",
  CRENEAU_PRIS: "Ce créneau vient d'être pris.",
  REPONSE_EN_COURS: "Une réponse part déjà pour cette demande.",
  ADRESSE_INDISPONIBLE: "L'adresse de transfert n'est pas encore disponible.",
};

export function requestErrorText(code: string): string | null {
  return ERRORS[code] ?? null;
}

export type ReplyMode = { kind: "REPONDRE" } | { kind: "QUESTION" } | { kind: "VERIFIER_EMAIL" } | { kind: "APPELER"; phone: string } | null;

/** Comment répondre au client depuis la fiche : par email confirmé seulement ; sinon vérifier l'email, ou appeler. */
export function replyMode(d: { readingState: string; light: string | null; contactConfirmed: boolean; contact: { email: string | null; phone: string | null } }): ReplyMode {
  if (d.readingState === "A_LIRE" || d.readingState === "EN_COURS" || d.readingState === "INDESIRABLE") return null;
  if (d.contact.email) {
    if (!d.contactConfirmed) return { kind: "VERIFIER_EMAIL" };
    return d.light === "ROUGE" ? { kind: "QUESTION" } : { kind: "REPONDRE" };
  }
  return d.contact.phone ? { kind: "APPELER", phone: d.contact.phone } : null;
}
