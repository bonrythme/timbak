import { safeQuestion } from "./safe-question.js";
import type { LocalSlot } from "./schemas.js";
import { dayText, hourText } from "./slot-text.js";

/*
 * Réponse proposée au client (T4.1 étape 2, PR 2b, ADR-045) : phrases fixes écrites par le code, le jour et l'heure du
 * créneau calculé par le code, ou la question de l'assistant passée au filtre `safeQuestion`. Jamais un prix. Le
 * dirigeant peut retoucher le texte avant de le mettre « À valider ».
 */
export type RequestReplyKind = "CRENEAU" | "QUESTION" | "MERCI";

export interface RequestReplyTextInput {
  name: string | null;
  light: "VERT" | "ORANGE" | "ROUGE" | null;
  slot: LocalSlot | null;
  question: string | null;
  /** Raison sociale (ou nom) de l'entreprise ; vide = pas de signature. */
  signature: string;
}

export function requestReplyText(input: RequestReplyTextInput): { kind: RequestReplyKind; subject: string; text: string } {
  const name = input.name?.replace(/\s+/g, " ").trim();
  const hello = name ? `Bonjour ${name},` : "Bonjour,";
  let kind: RequestReplyKind;
  let body: string;
  if (input.light === "ROUGE") {
    kind = "QUESTION";
    body = `Merci pour votre demande. ${safeQuestion(input.question)}`;
  } else if (input.slot) {
    kind = "CRENEAU";
    const s = input.slot;
    const when =
      s.jours && s.jours > 1
        ? `Je vous propose de commencer le ${dayText(s.date)} à ${hourText(s.debut)}, pour ${s.jours} jours de travail.`
        : `Je vous propose le ${dayText(s.date)} à ${hourText(s.debut)}.`;
    body = `Merci pour votre demande. ${when}\n\nCela vous convient-il ?`;
  } else {
    kind = "MERCI";
    body = "Merci pour votre demande. Je reviens vers vous rapidement avec une date.";
  }
  const signature = input.signature.trim();
  const text = `${hello}\n\n${body}\n\nBien cordialement,${signature ? `\n${signature}` : ""}`;
  return { kind, subject: "Votre demande", text };
}
