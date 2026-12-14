/** Factures et avoirs (T2.3, ADR-028) : valeurs alignées sur les énumérations de la migration 0012. */
/** `ACOMPTE` : facture d'acompte (T2.3 étape 2, ADR-029), numérotée dans la série F comme les factures. */
export const INVOICE_KINDS = ["FACTURE", "AVOIR", "ACOMPTE"] as const;
export type InvoiceKind = (typeof INVOICE_KINDS)[number];
export const INVOICE_STATUSES = ["BROUILLON", "EMISE"] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];
export const INVOICE_SERIES = ["F", "A"] as const;
export type InvoiceSeries = (typeof INVOICE_SERIES)[number];
/** Série d'un type de document : A pour les avoirs, F pour les factures et les factures d'acompte. */
export const seriesOf = (kind: InvoiceKind): InvoiceSeries => (kind === "AVOIR" ? "A" : "F");
export const LINE_NATURES = ["BIEN", "SERVICE"] as const;
export type LineNature = (typeof LINE_NATURES)[number];
export const OPERATION_NATURES = ["BIENS", "SERVICES", "BIENS_ET_SERVICES"] as const;
export type OperationNature = (typeof OPERATION_NATURES)[number];
export const PAYMENT_METHODS = ["VIREMENT", "CHEQUE", "ESPECES", "CARTE", "AUTRE"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
export const CLIENT_KINDS = ["PARTICULIER", "PROFESSIONNEL"] as const;
export type ClientKind = (typeof CLIENT_KINDS)[number];
/** États affichés d'une facture émise, calculés à la lecture (`invoiceState`). */
export const INVOICE_STATES = ["A_PAYER", "EN_RETARD", "PAYEE", "ANNULEE_PAR_AVOIR", "A_REMBOURSER"] as const;
export type InvoiceState = (typeof INVOICE_STATES)[number];

export const INVOICE_LIMITS = Object.freeze({
  maxPaymentDays: 60,
  /** Montant d'un paiement : 100 000 000,00 € au plus. */
  maxPaymentCents: 10_000_000_000,
  maxShareCapitalCents: 100_000_000_000,
});

/** Libellés de la nature de l'opération (mention de la facture électronique, obligatoire au 01/09/2027). */
export const OPERATION_NATURE_LABELS: Readonly<Record<OperationNature, string>> = Object.freeze({
  BIENS: "Livraison de biens",
  SERVICES: "Prestation de services",
  BIENS_ET_SERVICES: "Livraison de biens et prestation de services",
});
