import type { RateTotal } from "../documents/totals.js";
import type { FrozenLine } from "../quotes/frozen.js";
import type { Territory } from "../tax-rates/schemas.js";
import type { ClientKind, InvoiceKind, LineNature, OperationNature } from "./constants.js";
import type { Mentions } from "./mentions.js";

/** Identité de l'entreprise recopiée à l'émission : le PDF ne change pas si la fiche change. */
export interface InvoiceCompanySnapshot {
  legalName: string;
  isIndividual: boolean;
  legalFormLabel: string | null;
  addressLine1: string;
  addressLine2: string | null;
  postalCode: string;
  city: string;
  siret: string | null;
  /** Numéro de TVA confirmé par le dirigeant (null en franchise ou s'il n'est pas confirmé). */
  vatNumber: string | null;
}

/** Client recopié à l'émission (mêmes clés que la fiche : la lecture d'une facture émise les superpose à la fiche). */
export interface InvoiceClientSnapshot {
  name: string;
  email: string | null;
  phone: string | null;
  addressLine1: string | null;
  addressLine2: string | null;
  postalCode: string | null;
  city: string | null;
  kind: ClientKind;
  siren: string | null;
  /** T2.4 3c : pays du client à l'émission ; absent des factures émises avant (lu comme la fiche). */
  country?: string;
}

export interface FrozenInvoiceLine extends FrozenLine {
  nature: LineNature;
}

/** Tout ce qu'imprime le PDF d'une facture ou d'un avoir, figé dans la transaction d'émission. */
export interface FrozenInvoice {
  kind: InvoiceKind;
  number: string;
  issuedOn: string;
  dueOn: string;
  operationDate: string;
  operationNature: OperationNature;
  paymentDays: number;
  purchaseOrder: string | null;
  site: string | null;
  /** Note de la facture, ou motif de l'avoir. */
  note: string | null;
  quoteNumber: string | null;
  /** Avoir : la facture qu'il crédite. */
  credited: { number: string; issuedOn: string } | null;
  company: InvoiceCompanySnapshot;
  client: InvoiceClientSnapshot;
  lines: FrozenInvoiceLine[];
  chargesVat: boolean;
  byRate: RateTotal[];
  totalHtCents: number;
  totalVatCents: number;
  totalTtcCents: number;
  mentions: Mentions;
  territory: Territory;
  /** Facture de solde : acomptes déduits et total des travaux avant déduction (les totaux ci-dessus sont le reste). */
  deductions?: FrozenDeduction[];
  works?: { byRate: RateTotal[]; totalHtCents: number; totalVatCents: number; totalTtcCents: number };
  /** Avoir d'une facture de solde : part des lignes déjà réglée par les acomptes, non créditée par cet avoir. */
  coveredByDeposits?: { totalHtCents: number; totalVatCents: number; totalTtcCents: number };
}

export interface FrozenDeduction {
  number: string;
  issuedOn: string;
  totalHtCents: number;
  totalVatCents: number;
  totalTtcCents: number;
}
