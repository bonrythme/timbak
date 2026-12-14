/**
 * Totaux d'un devis (CLAUDE.md §3 règles 3 et 4, ADR-006) : entiers seulement.
 * Total de ligne arrondi au centime ; TVA arrondie une seule fois par taux, sur la somme des bases HT.
 */
import { QUOTE_LIMITS } from "./limits.js";

export interface PricedLine {
  /** Quantité en millièmes d'unité (T2.1). */
  qtyMilli: number;
  unitPriceCents: number;
  /** Taux en points de base (850 = 8,50 %). */
  vatBp: number;
}

export interface RateTotal {
  vatBp: number;
  baseCents: number;
  vatCents: number;
}

export interface QuoteTotals {
  lines: number[];
  byRate: RateTotal[];
  totalHtCents: number;
  totalVatCents: number;
  totalTtcCents: number;
}

function nonNegInt(v: number, what: string): bigint {
  if (!Number.isSafeInteger(v) || v < 0) throw new RangeError(`${what} invalide : ${v}`);
  return BigInt(v);
}

/** a ÷ b arrondi au plus proche, demi vers le haut (a ≥ 0, b > 0). */
function divRoundHalfUp(a: bigint, b: bigint): bigint {
  return (a * 2n + b) / (b * 2n);
}

function toSafe(v: bigint): number {
  if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError("TOTAL_TROP_GRAND");
  return Number(v);
}

/** Quantité (millièmes) × prix unitaire (centimes) ÷ 1 000, arrondi au centime, demi vers le haut. */
export function lineTotalCents(qtyMilli: number, unitPriceCents: number): number {
  return toSafe(divRoundHalfUp(nonNegInt(qtyMilli, "quantité") * nonNegInt(unitPriceCents, "prix"), 1_000n));
}

/** Montant × taux (points de base) ÷ 10 000, demi vers le haut. */
function applyBp(cents: bigint, bp: number): bigint {
  const b = nonNegInt(bp, "taux");
  if (b > 10_000n) throw new RangeError(`taux invalide : ${bp}`);
  return divRoundHalfUp(cents * b, 10_000n);
}

export function quoteTotals(lines: readonly PricedLine[], o: { chargesVat: boolean }): QuoteTotals {
  const totals = lines.map((l) => lineTotalCents(l.qtyMilli, l.unitPriceCents));
  const bases = new Map<number, bigint>();
  let ht = 0n;
  lines.forEach((l, i) => {
    applyBp(0n, l.vatBp); // contrôle du taux, même sans TVA
    const t = BigInt(totals[i]!);
    ht += t;
    bases.set(l.vatBp, (bases.get(l.vatBp) ?? 0n) + t);
  });
  const byRate: RateTotal[] = o.chargesVat
    ? [...bases.entries()]
        .sort((a, b) => b[0] - a[0])
        .map(([vatBp, base]) => ({ vatBp, baseCents: toSafe(base), vatCents: toSafe(applyBp(base, vatBp)) }))
    : [];
  const vat = byRate.reduce((s, r) => s + BigInt(r.vatCents), 0n);
  const ttc = ht + vat;
  if (ttc > BigInt(QUOTE_LIMITS.maxTotalCents)) throw new RangeError("TOTAL_TROP_GRAND");
  return { lines: totals, byRate, totalHtCents: toSafe(ht), totalVatCents: toSafe(vat), totalTtcCents: toSafe(ttc) };
}

/** Acompte = TTC × points de base ÷ 10 000, demi vers le haut. */
export function depositCents(totalTtcCents: number, depositBp: number): number {
  return toSafe(applyBp(nonNegInt(totalTtcCents, "total"), depositBp));
}
