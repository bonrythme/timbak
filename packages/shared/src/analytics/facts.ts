import type { InvoiceKind, LineNature } from "../invoices/constants.js";
import type { LedgerInvoice, LedgerMovement } from "../micro/ledger.js";
import type { QuoteStatus } from "../quotes/status.js";
import type { StockUnit } from "../stock/units.js";
import type { ExpenseRow } from "../expenses/register.js";

/*
 * T2.6 (ADR-036) — faits lus en base pour l'analyse d'activité. Tout est déjà figé (pièces émises, copies figées) ;
 * seul `currentPurchaseCents` vient du catalogue d'aujourd'hui, pour estimer les lignes émises avant l'étape 1.
 */

/** Pièce émise : facture, acompte ou avoir. Totaux figés, positifs ; un avoir se compte en négatif. */
export interface FactDoc {
  id: string;
  number: string;
  kind: InvoiceKind;
  /** Pour un avoir : le type de la pièce créditée (un avoir d'acompte n'a pas d'article). */
  creditedKind: InvoiceKind | null;
  /** Date d'émission au fuseau du territoire. */
  issuedOn: string;
  totalHtCents: number;
  totalVatCents: number;
  totalTtcCents: number;
  /** Client (identifiant) et nom pris sur la copie figée. */
  clientKey: string;
  clientName: string;
  /** Facture de solde (porte des déductions d'acomptes). */
  isBalance: boolean;
}

export interface FactLine {
  docId: string;
  catalogItemId: string | null;
  /** Nom actuel de l'article du catalogue (regroupement) ; null pour une ligne libre. */
  itemLabel: string | null;
  itemUnit: StockUnit | null;
  label: string;
  nature: LineNature;
  unit: StockUnit;
  qtyMilli: number;
  /** Total HT figé de la ligne, positif (le signe vient de la pièce). */
  lineTotalCents: number;
  purchasePriceHtCents: number | null;
  costFrozen: boolean;
  /** Prix d'achat actuel de l'article (catalogue), pour une ligne non figée. */
  currentPurchaseCents: number | null;
}

/** Devis signé (numéro attribué). */
export interface FactQuote {
  signedOn: string;
  status: QuoteStatus;
  /** Date d'accord, si le devis a été accepté (même s'il a été annulé ensuite). */
  acceptedOn: string | null;
}

/** Facture ou acompte payé en entier. */
export interface FactPaid {
  issuedOn: string;
  lastPaidOn: string;
}

export interface AnalyticsFacts {
  docs: FactDoc[];
  lines: FactLine[];
  /** Mouvements du livre des recettes (paiements, annulations, remboursements, recettes sans facture). */
  movements: LedgerMovement[];
  ledgerInvoices: Map<string, LedgerInvoice>;
  quotes: FactQuote[];
  paid: FactPaid[];
  /** T2.6 étape 2 (ADR-037) : frais de la fenêtre, déjà jugés (registre « Mes frais »). */
  expenses?: ExpenseRow[];
  /** L'entreprise a au moins une source de frais (relevé, facture reçue, saisie). */
  expenseSources?: boolean;
}
