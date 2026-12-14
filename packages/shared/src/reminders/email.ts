import { formatCents } from "../quotes/format.js";
import type { ReminderStep } from "./step.js";

/** Date ISO « 2027-01-15 » → « 15/01/2027 ». */
const frDate = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

/**
 * Indemnité forfaitaire pour frais de recouvrement, entre professionnels seulement : 40 € (code de commerce
 * L. 441-10 II et D. 441-5, version en vigueur depuis le 27/02/2021, relue sur Légifrance le 14/12/2026).
 */
const LATE_FEES =
  "Pour rappel, tout retard de paiement entre professionnels entraîne des pénalités de retard et une indemnité forfaitaire de 40 € pour frais de recouvrement (articles L. 441-10 et D. 441-5 du code de commerce).";

/**
 * Texte proposé pour une relance d'impayé (T2.5, ADR-035) : modèles fixes écrits à la main, sans appel à
 * l'assistant (choix de Nicolas), ton gradué, tutoiement ou vouvoiement lu dans la Mémoire d'entreprise.
 * Modifiable par le dirigeant avant l'envoi ([Ajuster]). Montants et dates viennent de la facture.
 */
const SUBJECT_MAX = 200;

export function defaultReminderEmail(i: {
  step: ReminderStep;
  number: string;
  balanceCents: number;
  dueOn: string;
  companyName: string;
  senderName: string | null;
  professional: boolean;
  address: "VOUS" | "TU";
}): { subject: string; text: string } {
  const signature = i.senderName ? `${i.senderName} — ${i.companyName}` : i.companyName;
  const amount = formatCents(i.balanceCents);
  const due = frDate(i.dueOn);
  const attached = i.address === "TU" ? "Tu trouveras la facture ci-jointe." : "Vous trouverez la facture ci-jointe.";
  const body =
    i.step === 1
      ? `Petit rappel : la facture n° ${i.number}, échue le ${due}, reste à régler (${amount}). Si le paiement est parti, merci de ne pas tenir compte de ce message.`
      : i.step === 2
        ? `Sauf erreur de notre part, la facture n° ${i.number} reste impayée depuis le ${due} (reste à régler : ${amount}). Merci de procéder au règlement dès que possible, ou de nous indiquer la date prévue.`
        : `Dernier rappel avant d'autres démarches : la facture n° ${i.number}, échue le ${due}, reste impayée (reste à régler : ${amount}). Merci de la régler dès réception de ce message.${i.professional ? `\n\n${LATE_FEES}` : ""}`;
  // L'objet d'un email tient en 200 caractères (emailSubjectSchema) : un très long nom d'entreprise est coupé.
  const head = `Relance — Facture ${i.number} — `;
  const subject = head.length + i.companyName.length <= SUBJECT_MAX ? head + i.companyName : `${head}${i.companyName.slice(0, SUBJECT_MAX - head.length - 1).trimEnd()}…`;
  return {
    subject,
    text: `Bonjour,\n\n${body}\n\n${attached}\n\nCordialement,\n${signature}`,
  };
}
