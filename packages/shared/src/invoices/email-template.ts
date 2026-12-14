import { formatCents } from "../quotes/format.js";

/** Date ISO « 2027-01-13 » → « 13/01/2027 ». */
const frDate = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

/**
 * Texte proposé pour envoyer une facture ou un avoir émis (T2.3, ADR-028) : modèle fixe, sans appel à l'assistant,
 * modifiable par le dirigeant avant l'envoi. Montant TTC et échéance viennent de la facture figée.
 */
export function defaultInvoiceEmail(i: {
  kind: "FACTURE" | "AVOIR" | "ACOMPTE";
  /** Facture de solde (elle déduit des acomptes). */
  balance?: boolean;
  number: string;
  companyName: string;
  senderName: string | null;
  totalTtcCents: number;
  dueOn: string | null;
  creditedNumber?: string | null;
  /** Déjà transmise par la plateforme officielle (T2.4 étape 3b) : l'email n'en est qu'une copie. */
  viaPlatform?: boolean;
}): { subject: string; text: string } {
  const signature = i.senderName ? `${i.senderName} — ${i.companyName}` : i.companyName;
  const word = i.kind === "AVOIR" ? "avoir" : i.kind === "ACOMPTE" ? "facture d'acompte" : i.balance ? "facture de solde" : "facture";
  const title = word.charAt(0).toUpperCase() + word.slice(1);
  const tail =
    i.kind === "AVOIR"
      ? i.creditedNumber
        ? `, qui se rapporte à la facture n° ${i.creditedNumber}`
        : ""
      : `${i.balance ? " (acomptes déduits)" : ""}${i.dueOn ? `, à régler avant le ${frDate(i.dueOn)}` : ""}`;
  return {
    subject: `${title} ${i.number} — ${i.companyName}`,
    text: `Bonjour,\n\nVeuillez trouver ci-joint notre ${word} n° ${i.number} d'un montant de ${formatCents(i.totalTtcCents)} TTC${tail}.${i.viaPlatform ? "\n\nCopie : la facture officielle vous a été transmise par votre plateforme de facturation." : ""}\n\nCordialement,\n${signature}`,
  };
}
