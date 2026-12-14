import { addDays } from "../dates/local-date.js";

/*
 * Mon disponible (T2.4 étape 2, ADR-031, spec § 4.3) : solde en banque − cotisations à payer − TVA à reverser,
 * calculés à la date du solde (la plus ancienne si plusieurs comptes). Calcul seulement, aucun conseil.
 */

export interface AccountBalance {
  accountId: string;
  cents: number;
  on: string;
}

/** Somme des derniers soldes connus de chaque compte, datée du plus ancien ; null sans aucun solde. */
export function bankPosition(balances: readonly AccountBalance[]): { cents: number; on: string } | null {
  if (balances.length === 0) return null;
  return { cents: balances.reduce((s, b) => s + b.cents, 0), on: balances.reduce((m, b) => (b.on < m ? b.on : m), balances[0]!.on) };
}

export interface UrssafPeriodDue {
  start: string;
  end: string;
  /** Total figé de la déclaration, null si la période n'est pas déclarée. */
  declaredCents: number | null;
  /** Total recalculé (livre des recettes) pour une période non déclarée ou en cours. */
  estimatedCents: number;
  paid: boolean;
}

/** Cotisations à payer : déclarées non payées (total figé) + estimées (« environ »). */
export function urssafDue(periods: readonly UrssafPeriodDue[]): { cents: number; declaredCents: number; estimatedCents: number } {
  let declaredCents = 0;
  let estimatedCents = 0;
  for (const p of periods) {
    if (p.paid) continue;
    if (p.declaredCents !== null) declaredCents += p.declaredCents;
    else estimatedCents += p.estimatedCents;
  }
  return { cents: declaredCents + estimatedCents, declaredCents, estimatedCents };
}

export interface Available {
  bankCents: number;
  asOf: string;
  urssafCents: number;
  /** null : l'entreprise ne facture pas la TVA. */
  vatCents: number | null;
  availableCents: number;
  /** Dernier relevé de plus de 7 jours (ambre). */
  stale: boolean;
}

export const STALE_DAYS = 7;

export function availableNet(i: { bank: { cents: number; on: string } | null; urssafCents: number; vatCents: number | null; today: string }): Available | null {
  if (!i.bank) return null;
  return {
    bankCents: i.bank.cents,
    asOf: i.bank.on,
    urssafCents: i.urssafCents,
    vatCents: i.vatCents,
    availableCents: i.bank.cents - i.urssafCents - (i.vatCents ?? 0),
    stale: addDays(i.bank.on, STALE_DAYS) < i.today,
  };
}
