import { formatCents } from "../quotes/format.js";

/** Date ISO « 2027-01-13 » → « 13/01/2027 ». */
const frDate = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

/**
 * Texte proposé pour envoyer une facture ou un avoir émis (T2.3, ADR-028) : modèle fixe, sans appel à l'assistant,
 * modifiable par le dirigeant avant l'envoi. Montant TTC et échéance viennent de la facture figée.
 */
export function defaultInvoiceEmail(i: {
  kind: "FACTURE" | "AVOIR";
  number: string;
  companyName: string;
  senderName: string | null;
  totalTtcCents: number;
  dueOn: string | null;
  creditedNumber?: string | null;
}): { subject: string; text: string } {
  const signature = i.senderName ? `${i.senderName} — ${i.companyName}` : i.companyName;
  const word = i.kind === "AVOIR" ? "avoir" : "facture";
  const tail =
    i.kind === "AVOIR"
      ? i.creditedNumber
        ? `, qui se rapporte à la facture n° ${i.creditedNumber}`
        : ""
      : i.dueOn
        ? `, à régler avant le ${frDate(i.dueOn)}`
        : "";
  return {
    subject: `${i.kind === "AVOIR" ? "Avoir" : "Facture"} ${i.number} — ${i.companyName}`,
    text: `Bonjour,\n\nVeuillez trouver ci-joint notre ${word} n° ${i.number} d'un montant de ${formatCents(i.totalTtcCents)} TTC${tail}.\n\nCordialement,\n${signature}`,
  };
}
