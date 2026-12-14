/**
 * Factures d'acompte et facture de solde (T2.3 étape 2, ADR-029). Entiers seulement.
 *
 * - L'acompte part d'un montant TTC (celui du devis, un pourcentage ou une saisie) : la TVA d'un acompte est exigible à
 *   l'encaissement, c'est la part de TVA contenue dans le montant (écart assumé avec ADR-006, qui part de la base HT).
 *   Ainsi l'acompte facturé est exactement celui imprimé sur le devis.
 * - Le solde reprend les travaux (ADR-006) et retire, taux par taux, base et TVA des acomptes déduits : acomptes +
 *   solde = travaux, au centime, pour chaque taux.
 */
import { depositCents, type DocumentTotals, type RateTotal } from "../documents/totals.js";

export const DEPOSIT_MODES = ["DEVIS", "POURCENTAGE", "MONTANT"] as const;
export type DepositMode = (typeof DEPOSIT_MODES)[number];

/** Montant TTC de l'acompte demandé ; `null` si le devis ne prévoit pas d'acompte et qu'on demande « celui du devis ». */
export function depositAmountCents(mode: DepositMode, value: number | null, quote: { totalTtcCents: number; depositCents: number | null }): number | null {
  if (mode === "DEVIS") return quote.depositCents;
  if (mode === "POURCENTAGE") return depositCents(quote.totalTtcCents, value ?? 0);
  return value;
}

/** Ce qu'on peut encore demander en acompte : TTC du devis − acomptes émis et non annulés (jamais négatif). */
export function depositRemainingCents(quoteTtcCents: number, liveDepositsTtcCents: readonly number[]): number {
  return Math.max(0, quoteTtcCents - liveDepositsTtcCents.reduce((s, v) => s + v, 0));
}

export interface DepositWeight {
  vatBp: number;
  /** Poids du taux : TTC du devis pour ce taux. */
  weightCents: number;
}

export type DepositTotals = Omit<DocumentTotals, "lines">;

/**
 * Répartit un acompte TTC entre les taux du devis au prorata de leur TTC (plus grand reste ; ex æquo : taux le plus
 * élevé d'abord), puis sépare base et TVA contenue : base = arrondi(montant × 10 000 ÷ (10 000 + taux)), TVA = reste.
 */
export function splitDeposit(amountCents: number, weights: readonly DepositWeight[], chargesVat: boolean): DepositTotals {
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) throw new RangeError(`acompte invalide : ${amountCents}`);
  if (!chargesVat) return { byRate: [], totalHtCents: amountCents, totalVatCents: 0, totalTtcCents: amountCents };
  const ws = weights.filter((w) => w.weightCents > 0).sort((a, b) => b.vatBp - a.vatBp);
  const total = ws.reduce((s, w) => s + BigInt(w.weightCents), 0n);
  if (total === 0n) throw new RangeError("acompte : aucun montant à répartir");
  const amount = BigInt(amountCents);
  const parts = ws.map((w) => {
    const num = amount * BigInt(w.weightCents);
    return { vatBp: w.vatBp, share: num / total, rest: num % total };
  });
  let left = amount - parts.reduce((s, p) => s + p.share, 0n);
  const order = parts.map((_, i) => i).sort((a, b) => (parts[b]!.rest === parts[a]!.rest ? 0 : parts[b]!.rest > parts[a]!.rest ? 1 : -1));
  for (const i of order) {
    if (left === 0n) break;
    parts[i]!.share += 1n;
    left -= 1n;
  }
  const byRate: RateTotal[] = parts
    .filter((p) => p.share > 0n)
    .map((p) => {
      const base = (p.share * 20_000n + BigInt(10_000 + p.vatBp)) / (BigInt(10_000 + p.vatBp) * 2n);
      return { vatBp: p.vatBp, baseCents: Number(base), vatCents: Number(p.share - base) };
    });
  const ht = byRate.reduce((s, r) => s + r.baseCents, 0);
  const vat = byRate.reduce((s, r) => s + r.vatCents, 0);
  return { byRate, totalHtCents: ht, totalVatCents: vat, totalTtcCents: ht + vat };
}

/**
 * Acompte réparti sur ce qui reste à demander, taux par taux : reste = travaux (ADR-006) − acomptes vivants, base et
 * TVA séparément. Le dernier acompte (montant = tout le reste) en est le complément exact ; un acompte partiel est
 * réparti au prorata du reste TTC de chaque taux, puis base et TVA sont bornées au reste du taux (au centime près, la
 * TVA contenue peut alors s'écarter d'un centime). Ainsi acomptes + solde = travaux et le solde n'est jamais négatif.
 * `null` quand ce n'est pas applicable (montant > reste, taux absent des travaux, reste déjà négatif) : l'appelant
 * revient à `splitDeposit`.
 */
export function splitDepositOnRest(amountCents: number, works: readonly RateTotal[], already: readonly RateTotal[]): DepositTotals | null {
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) throw new RangeError(`acompte invalide : ${amountCents}`);
  const done = new Map(sumByRate([already]).map((d) => [d.vatBp, d]));
  for (const vatBp of done.keys()) if (!works.some((w) => w.vatBp === vatBp)) return null;
  const rest = sumByRate([works]).map((w) => {
    const d = done.get(w.vatBp);
    return { vatBp: w.vatBp, baseCents: w.baseCents - (d?.baseCents ?? 0), vatCents: w.vatCents - (d?.vatCents ?? 0) };
  });
  if (rest.some((r) => r.baseCents < 0 || r.vatCents < 0)) return null;
  const restTtc = rest.reduce((s, r) => s + r.baseCents + r.vatCents, 0);
  if (amountCents > restTtc) return null;
  let byRate: RateTotal[];
  if (amountCents === restTtc) {
    byRate = rest.filter((r) => r.baseCents > 0 || r.vatCents > 0);
  } else {
    const split = splitDeposit(
      amountCents,
      rest.map((r) => ({ vatBp: r.vatBp, weightCents: r.baseCents + r.vatCents })),
      true,
    );
    byRate = split.byRate.map((p) => {
      const r = rest.find((x) => x.vatBp === p.vatBp)!;
      const share = p.baseCents + p.vatCents;
      if (p.baseCents > r.baseCents) return { vatBp: p.vatBp, baseCents: r.baseCents, vatCents: share - r.baseCents };
      if (p.vatCents > r.vatCents) return { vatBp: p.vatBp, baseCents: share - r.vatCents, vatCents: r.vatCents };
      return p;
    });
  }
  const ht = byRate.reduce((s, r) => s + r.baseCents, 0);
  const vat = byRate.reduce((s, r) => s + r.vatCents, 0);
  return { byRate, totalHtCents: ht, totalVatCents: vat, totalTtcCents: ht + vat };
}

/** Additionne des totaux par taux (taux décroissants). */
export function sumByRate(lists: readonly (readonly RateTotal[])[]): RateTotal[] {
  const m = new Map<number, RateTotal>();
  for (const list of lists)
    for (const r of list) {
      const c = m.get(r.vatBp) ?? { vatBp: r.vatBp, baseCents: 0, vatCents: 0 };
      m.set(r.vatBp, { vatBp: r.vatBp, baseCents: c.baseCents + r.baseCents, vatCents: c.vatCents + r.vatCents });
    }
  return [...m.values()].sort((a, b) => b.vatBp - a.vatBp);
}

/**
 * Totaux d'une facture de solde : travaux − acomptes déduits, taux par taux (sans TVA : sur le total HT, taux 0).
 * Un reste négatif pour un taux refuse le solde (`ACOMPTES_SUPERIEURS`, avec le taux en cause).
 */
export function balanceAfterDeposits(
  works: DocumentTotals,
  deductions: readonly RateTotal[],
  chargesVat: boolean,
): DocumentTotals | { error: "ACOMPTES_SUPERIEURS"; vatBp: number } {
  if (deductions.length === 0) return works;
  if (!chargesVat) {
    const ht = works.totalHtCents - deductions.reduce((s, d) => s + d.baseCents, 0);
    if (ht < 0) return { error: "ACOMPTES_SUPERIEURS", vatBp: 0 };
    return { lines: works.lines, byRate: [], totalHtCents: ht, totalVatCents: 0, totalTtcCents: ht };
  }
  const ded = new Map(sumByRate([deductions]).map((d) => [d.vatBp, d]));
  const rates = [...new Set([...works.byRate.map((r) => r.vatBp), ...ded.keys()])].sort((a, b) => b - a);
  const byRate: RateTotal[] = [];
  for (const vatBp of rates) {
    const w = works.byRate.find((r) => r.vatBp === vatBp) ?? { vatBp, baseCents: 0, vatCents: 0 };
    const d = ded.get(vatBp) ?? { vatBp, baseCents: 0, vatCents: 0 };
    const base = w.baseCents - d.baseCents;
    const vat = w.vatCents - d.vatCents;
    if (base < 0 || vat < 0) return { error: "ACOMPTES_SUPERIEURS", vatBp };
    if (base > 0 || vat > 0) byRate.push({ vatBp, baseCents: base, vatCents: vat });
  }
  const ht = byRate.reduce((s, r) => s + r.baseCents, 0);
  const vat = byRate.reduce((s, r) => s + r.vatCents, 0);
  return { lines: works.lines, byRate, totalHtCents: ht, totalVatCents: vat, totalTtcCents: ht + vat };
}

/** « 30 % », « 33,5 % », « 5,5 % » à partir de points de base. */
export function percentLabel(bp: number): string {
  const s = (bp / 100).toFixed(2).replace(/\.?0+$/, "").replace(".", ",");
  return `${s} %`;
}

/** Libellé de la ligne d'une facture d'acompte (une ligne par taux). */
export function depositLineLabel(o: { percentBp: number | null; quoteNumber: string; vatBp: number; multiRate: boolean }): string {
  const head = o.percentBp ? `Acompte de ${percentLabel(o.percentBp)} sur le devis ${o.quoteNumber}` : `Acompte sur le devis ${o.quoteNumber}`;
  return o.multiRate ? `${head} (TVA ${percentLabel(o.vatBp)})` : head;
}
