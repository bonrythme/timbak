import { formatCents } from "./format.js";

/** Date ISO « 2027-01-13 » → « 13/01/2027 ». */
const frDate = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

/**
 * Texte proposé pour envoyer un devis signé (T2.2 étape 2, ADR-027) : modèle fixe, sans appel à l'assistant,
 * modifiable par le dirigeant avant l'envoi.
 */
export function defaultQuoteEmail(q: { number: string; companyName: string; senderName: string | null; totalTtcCents: number; validUntil: string | null }): { subject: string; text: string } {
  const validity = q.validUntil ? `, valable jusqu'au ${frDate(q.validUntil)}` : "";
  const signature = q.senderName ? `${q.senderName} — ${q.companyName}` : q.companyName;
  return {
    subject: `Devis ${q.number} — ${q.companyName}`,
    text: `Bonjour,\n\nVeuillez trouver ci-joint notre devis n° ${q.number} d'un montant de ${formatCents(q.totalTtcCents)} TTC${validity}.\n\nCordialement,\n${signature}`,
  };
}
