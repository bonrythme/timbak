/*
 * États d'une facture reçue et statuts envoyés (T2.4 étape 3a, ADR-032). La plateforme fait foi : un statut lu,
 * même émis hors de Timbak, fait avancer l'état local.
 */

export const RECEIVED_STATES = ["A_REGARDER", "VALIDEE", "PAYEE", "REFUSEE", "ANCIENNE"] as const;
export type ReceivedInvoiceState = (typeof RECEIVED_STATES)[number];
export const STATUS_KINDS = ["VALIDEE", "PAYEE", "REFUSEE"] as const;
export type StatusKind = (typeof STATUS_KINDS)[number];

/** État local d'après les statuts lus : refus d'abord, puis paiement, puis validation. */
export function stateFromEvents(codes: readonly string[], receivedBeforeActivation: boolean): ReceivedInvoiceState {
  const has = (c: string) => codes.includes(c);
  if (has("fr:210")) return "REFUSEE";
  if (has("fr:211") || has("fr:212")) return "PAYEE";
  if (has("fr:205")) return "VALIDEE";
  return receivedBeforeActivation ? "ANCIENNE" : "A_REGARDER";
}

const CODES: Record<StatusKind, "fr:205" | "fr:211" | "fr:210"> = { VALIDEE: "fr:205", PAYEE: "fr:211", REFUSEE: "fr:210" };
export function statusCodeFor(kind: StatusKind): "fr:205" | "fr:211" | "fr:210" {
  return CODES[kind];
}

/**
 * Motifs de refus en mots simples → codes de la liste officielle des refus (norme XP Z12-012, liste CDAR).
 * Pas de motif « autre » dans cette liste : la note libre accompagne le motif choisi.
 * Orthographe exacte attendue par la plateforme à confirmer au premier essai sur le bac à sable (ADR-032).
 */
export const REFUSAL_REASONS = {
  MONTANT_FAUX: { code: "MONTANTTOTAL_ERR", label: "Le montant est faux" },
  TVA_FAUSSE: { code: "TX_TVA_ERR", label: "Le taux de TVA est faux" },
  DEJA_RECUE: { code: "DOUBLE_FACT", label: "Je l'ai déjà reçue" },
  PAS_COMMANDE: { code: "TRANSAC_INC", label: "Je n'ai rien commandé" },
} as const;
export type RefusalReason = keyof typeof REFUSAL_REASONS;
export const REFUSAL_REASON_KEYS = Object.keys(REFUSAL_REASONS) as RefusalReason[];

export function refusalCode(reason: RefusalReason): string {
  return REFUSAL_REASONS[reason].code;
}

/**
 * Gestes permis selon l'état. Le passage de « validée » à « refusée » n'est pas documenté par la plateforme :
 * refuser n'est possible qu'avant « C'est bon » (ADR-032).
 */
export function statusAllowed(from: ReceivedInvoiceState, kind: StatusKind): boolean {
  switch (from) {
    case "A_REGARDER":
    case "ANCIENNE":
      return true;
    case "VALIDEE":
      return kind === "PAYEE";
    default:
      return false;
  }
}
