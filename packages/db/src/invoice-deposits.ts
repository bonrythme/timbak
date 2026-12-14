import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import {
  depositAmountCents,
  depositLineLabel,
  depositRemainingCents,
  invoiceState,
  splitDeposit,
  splitDepositOnRest,
  sumByRate,
  vatOfBase,
  type DepositMode,
  type DepositTotals,
  type DepositWeight,
  type LineNature,
  type RateTotal,
  type VatCategory,
} from "@timbak/shared";
import type { Tx } from "./org-context.js";
import type { VatContext } from "./quotes.js";
import { catalogItems, invoiceDepositDeductions, invoicePayments, invoiceVatTotals, invoices, quoteLines, quotes } from "./schema/index.js";

/*
 * Factures d'acompte et de solde (T2.3 étape 2, ADR-029) : lectures communes au brouillon, à l'aperçu et à
 * l'émission. Toujours appelé dans `withOrgContext` (RLS). Les calculs viennent de `@timbak/shared`.
 */

/** Facture d'acompte émise et non annulée par avoir, avec ses totaux figés. */
export interface LiveDeposit {
  id: string;
  number: string;
  issuedOn: string;
  totalHtCents: number;
  totalVatCents: number;
  totalTtcCents: number;
  /** Par taux (sans TVA : un seul taux 0, base = total HT). */
  byRate: RateTotal[];
  paidCents: number;
}

/**
 * Acomptes émis d'un devis qui ne sont pas entièrement annulés par un avoir (un avoir d'acompte est toujours total).
 * Dans l'ordre d'émission. À lire sous le verrou du devis quand on va s'en servir pour émettre.
 */
export async function liveDeposits(tx: Tx, quoteId: string): Promise<LiveDeposit[]> {
  const rows = await tx
    .select()
    .from(invoices)
    .where(and(eq(invoices.quoteId, quoteId), eq(invoices.kind, "ACOMPTE"), eq(invoices.status, "EMISE")))
    .orderBy(asc(invoices.seq), asc(invoices.year));
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const credited = await tx
    .select({ id: invoices.creditedInvoiceId, ttc: sql<string>`sum(${invoices.totalTtcCents})::text` })
    .from(invoices)
    .where(and(eq(invoices.kind, "AVOIR"), eq(invoices.status, "EMISE"), inArray(invoices.creditedInvoiceId, ids)))
    .groupBy(invoices.creditedInvoiceId);
  const creditedOf = new Map(credited.map((c) => [c.id!, Number(c.ttc)]));
  const rates = await tx.select().from(invoiceVatTotals).where(inArray(invoiceVatTotals.invoiceId, ids)).orderBy(desc(invoiceVatTotals.vatBp));
  const pays = await tx
    .select({
      id: invoicePayments.invoiceId,
      net: sql<string>`sum(CASE WHEN ${invoicePayments.cancelsPaymentId} IS NULL THEN ${invoicePayments.amountCents} ELSE -${invoicePayments.amountCents} END)::text`,
    })
    .from(invoicePayments)
    .where(inArray(invoicePayments.invoiceId, ids))
    .groupBy(invoicePayments.invoiceId);
  const paidOf = new Map(pays.map((p) => [p.id, Number(p.net)]));
  return rows
    .filter((r) => (creditedOf.get(r.id) ?? 0) < (r.totalTtcCents ?? 0))
    .map((r) => {
      const own = rates.filter((x) => x.invoiceId === r.id).map((x) => ({ vatBp: x.vatBp, baseCents: x.baseCents, vatCents: x.vatCents }));
      return {
        id: r.id,
        number: r.number!,
        issuedOn: r.issuedOn!,
        totalHtCents: r.totalHtCents ?? 0,
        totalVatCents: r.totalVatCents ?? 0,
        totalTtcCents: r.totalTtcCents ?? 0,
        byRate: own.length > 0 ? own : [{ vatBp: 0, baseCents: r.totalHtCents ?? 0, vatCents: 0 }],
        paidCents: paidOf.get(r.id) ?? 0,
      };
    });
}

/** Ce que le solde déduit, par taux (sans TVA : taux 0). */
export function deductionsByRate(deposits: readonly LiveDeposit[]): RateTotal[] {
  return sumByRate(deposits.map((d) => d.byRate));
}

/** Devis vu par une facture d'acompte : figé à la signature. */
export interface QuoteDepositBasis {
  number: string;
  totalTtcCents: number;
  depositBp: number | null;
  depositCents: number | null;
  /** Lignes figées du devis, avec la catégorie de TVA et la nature (article du catalogue = fourniture). */
  lines: { vatCategory: VatCategory; vatBp: number; lineTotalCents: number; nature: LineNature }[];
}

export async function quoteDepositBasis(tx: Tx, quoteId: string): Promise<QuoteDepositBasis | null> {
  const [q] = await tx
    .select({ number: quotes.number, ttc: quotes.totalTtcCents, bp: quotes.depositBp, dep: quotes.depositCents })
    .from(quotes)
    .where(eq(quotes.id, quoteId));
  if (!q?.number) return null;
  const lines = await tx
    .select({ cat: quoteLines.vatCategory, bp: quoteLines.vatBp, total: quoteLines.lineTotalCents, kind: catalogItems.kind })
    .from(quoteLines)
    .leftJoin(catalogItems, eq(catalogItems.id, quoteLines.catalogItemId))
    .where(eq(quoteLines.quoteId, quoteId))
    .orderBy(asc(quoteLines.position));
  return {
    number: q.number,
    totalTtcCents: q.ttc ?? 0,
    depositBp: q.bp,
    depositCents: q.dep,
    lines: lines.map((l) => ({ vatCategory: l.cat as VatCategory, vatBp: l.bp ?? 0, lineTotalCents: l.total ?? 0, nature: l.kind === "ARTICLE" ? "BIEN" : "SERVICE" })),
  };
}

/** Une ligne d'acompte par taux, calculée (jamais saisie). */
export interface DepositLine {
  label: string;
  vatCategory: VatCategory;
  vatBp: number;
  baseCents: number;
  nature: LineNature;
}

export interface DepositComputation {
  /** Montant TTC demandé ; null si « acompte du devis » et que le devis n'en prévoit pas. */
  amountCents: number | null;
  alreadyRequestedCents: number;
  remainingCents: number;
  totals: DepositTotals | null;
  lines: DepositLine[];
  blocker: "ACOMPTE_NON_PREVU" | "ACOMPTE_TROP_GRAND" | null;
}

/**
 * Calcule une facture d'acompte : montant, reste du devis (acomptes vivants, hors celui-ci), répartition par taux au
 * prorata du TTC du devis (taux relus à la date de l'acompte : `vat`). Sans taux connus : aucune ligne.
 */
export function computeDeposit(
  basis: QuoteDepositBasis,
  mode: DepositMode,
  value: number | null,
  others: readonly LiveDeposit[],
  vat: VatContext,
): DepositComputation {
  const amount = depositAmountCents(mode, value, basis);
  const already = others.reduce((s, d) => s + d.totalTtcCents, 0);
  const remaining = depositRemainingCents(basis.totalTtcCents, others.map((d) => d.totalTtcCents));
  const base = { amountCents: amount, alreadyRequestedCents: already, remainingCents: remaining };
  if (amount === null) return { ...base, totals: null, lines: [], blocker: "ACOMPTE_NON_PREVU" };
  if (amount <= 0 || amount > remaining) return { ...base, totals: null, lines: [], blocker: "ACOMPTE_TROP_GRAND" };
  const chargesVat = vat.settings?.chargesVat ?? true;
  if (!vat.settings || (chargesVat && basis.lines.some((l) => !vat.rates.has(l.vatCategory)))) return { ...base, totals: null, lines: [], blocker: null };
  // Groupes par taux du jour : poids = TTC du devis (au taux du devis) ; catégorie et nature reprises du plus gros poste.
  const groups = new Map<number, { weight: bigint; base: number; cat: VatCategory; catWeight: bigint; natures: Set<LineNature> }>();
  for (const l of basis.lines) {
    const rate = chargesVat ? vat.rates.get(l.vatCategory)! : 0;
    const w = (BigInt(l.lineTotalCents) * BigInt(10_000 + l.vatBp)) / 10_000n;
    const g = groups.get(rate) ?? { weight: 0n, base: 0, cat: l.vatCategory, catWeight: -1n, natures: new Set<LineNature>() };
    g.weight += w;
    g.base += l.lineTotalCents;
    if (w > g.catWeight) {
      g.cat = l.vatCategory;
      g.catWeight = w;
    }
    g.natures.add(l.nature);
    groups.set(rate, g);
  }
  const weights: DepositWeight[] = [...groups.entries()].map(([vatBp, g]) => ({ vatBp, weightCents: Number(g.weight) }));
  if (weights.every((w) => w.weightCents === 0)) weights.splice(0, weights.length, { vatBp: weights[0]?.vatBp ?? 0, weightCents: 1 });
  // Avec TVA : réparti sur ce qui reste des travaux, taux par taux (le dernier acompte en est le complément exact), pour
  // que le solde ne soit jamais refusé pour un centime d'arrondi ; repli sur la répartition au prorata du devis.
  const works = [...groups.entries()].map(([vatBp, g]) => ({ vatBp, baseCents: g.base, vatCents: vatOfBase(g.base, vatBp) }));
  const totals =
    (chargesVat ? splitDepositOnRest(amount, works, others.flatMap((d) => d.byRate)) : null) ?? splitDeposit(amount, weights, chargesVat);
  const percentBp = mode === "DEVIS" ? basis.depositBp : mode === "POURCENTAGE" ? value : null;
  const parts = chargesVat ? totals.byRate : [{ vatBp: 0, baseCents: totals.totalHtCents, vatCents: 0 }];
  const lines = parts.map((r) => {
    const g = groups.get(r.vatBp) ?? [...groups.values()][0]!;
    return {
      label: depositLineLabel({ percentBp, quoteNumber: basis.number, vatBp: r.vatBp, multiRate: parts.length > 1 }),
      vatCategory: g.cat,
      vatBp: r.vatBp,
      baseCents: r.baseCents,
      nature: (g.natures.has("SERVICE") ? "SERVICE" : "BIEN") as LineNature,
    };
  });
  return { ...base, totals, lines, blocker: null };
}

/** Déductions figées d'une facture de solde émise, regroupées par acompte. */
export async function frozenDeductions(tx: Tx, invoiceId: string): Promise<{ depositInvoiceId: string; number: string; issuedOn: string; byRate: RateTotal[] }[]> {
  const rows = await tx
    .select()
    .from(invoiceDepositDeductions)
    .where(eq(invoiceDepositDeductions.invoiceId, invoiceId))
    .orderBy(asc(invoiceDepositDeductions.depositNumber), desc(invoiceDepositDeductions.vatBp));
  const out = new Map<string, { depositInvoiceId: string; number: string; issuedOn: string; byRate: RateTotal[] }>();
  for (const r of rows) {
    const d = out.get(r.depositInvoiceId) ?? { depositInvoiceId: r.depositInvoiceId, number: r.depositNumber, issuedOn: r.depositIssuedOn, byRate: [] };
    d.byRate.push({ vatBp: r.vatBp, baseCents: r.baseCents, vatCents: r.vatCents });
    out.set(r.depositInvoiceId, d);
  }
  return [...out.values()];
}

/**
 * Facture de solde encore vivante qui déduit cet acompte : émise et pas entièrement annulée par avoir. Un acompte
 * ainsi déduit ne peut plus être annulé (le client paierait deux fois) ; une fois le solde annulé, il redevient libre.
 */
export async function liveBalanceDeducting(tx: Tx, depositInvoiceId: string): Promise<string | null> {
  // Même définition que `liveInvoiceForQuote` : une ligne dont la quantité n'est pas entièrement créditée (un solde à
  // 0 € reste ainsi vivant tant qu'aucun avoir ne l'a annulé).
  const rows = await tx.execute<{ id: string }>(sql`
    SELECT b.id FROM invoice_deposit_deductions d JOIN invoices b ON b.id = d.invoice_id
    WHERE d.deposit_invoice_id = ${depositInvoiceId} AND b.status = 'EMISE'
      AND EXISTS (
        SELECT 1 FROM invoice_lines l
        WHERE l.invoice_id = b.id
          AND l.qty_milli > coalesce((
            SELECT sum(c.qty_milli) FROM invoice_lines c JOIN invoices a ON a.id = c.invoice_id
            WHERE c.credited_line_id = l.id AND a.kind = 'AVOIR' AND a.status = 'EMISE'), 0))
    LIMIT 1`);
  return rows[0]?.id ?? null;
}

/** Parmi `ids`, les factures émises dont toutes les lignes sont entièrement créditées par des avoirs émis (quantités). */
export async function fullyCreditedIds(tx: Tx, ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await tx.execute<{ id: string }>(sql`
    SELECT b.id FROM invoices b
    WHERE b.id IN (${sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `)})
      AND NOT EXISTS (
        SELECT 1 FROM invoice_lines l
        WHERE l.invoice_id = b.id
          AND l.qty_milli > coalesce((
            SELECT sum(c.qty_milli) FROM invoice_lines c JOIN invoices a ON a.id = c.invoice_id
            WHERE c.credited_line_id = l.id AND a.kind = 'AVOIR' AND a.status = 'EMISE'), 0))`);
  return new Set(rows.map((r) => r.id));
}

export type QuoteDepositState = "BROUILLON" | "A_PAYER" | "EN_RETARD" | "PAYEE" | "ANNULEE_PAR_AVOIR" | "A_REMBOURSER";

/** Factures d'acompte d'un devis (brouillons compris), dans l'ordre de création, avec leur état du jour. */
export async function depositsOfQuote(tx: Tx, quoteId: string, today: string): Promise<{ id: string; number: string | null; totalTtcCents: number | null; state: QuoteDepositState }[]> {
  const rows = await tx
    .select({ id: invoices.id, number: invoices.number, status: invoices.status, ttc: invoices.totalTtcCents, dueOn: invoices.dueOn })
    .from(invoices)
    .where(and(eq(invoices.quoteId, quoteId), eq(invoices.kind, "ACOMPTE")))
    .orderBy(asc(invoices.createdAt), asc(invoices.id));
  const issued = rows.filter((r) => r.status === "EMISE").map((r) => r.id);
  const credited = issued.length
    ? await tx
        .select({ id: invoices.creditedInvoiceId, ttc: sql<string>`sum(${invoices.totalTtcCents})::text` })
        .from(invoices)
        .where(and(eq(invoices.kind, "AVOIR"), eq(invoices.status, "EMISE"), inArray(invoices.creditedInvoiceId, issued)))
        .groupBy(invoices.creditedInvoiceId)
    : [];
  const creditedOf = new Map(credited.map((c) => [c.id!, Number(c.ttc)]));
  const pays = issued.length
    ? await tx
        .select({
          id: invoicePayments.invoiceId,
          net: sql<string>`sum(CASE WHEN ${invoicePayments.cancelsPaymentId} IS NULL THEN ${invoicePayments.amountCents} ELSE -${invoicePayments.amountCents} END)::text`,
        })
        .from(invoicePayments)
        .where(inArray(invoicePayments.invoiceId, issued))
        .groupBy(invoicePayments.invoiceId)
    : [];
  const paidOf = new Map(pays.map((p) => [p.id, Number(p.net)]));
  return rows.map((r) => ({
    id: r.id,
    number: r.number,
    totalTtcCents: r.status === "EMISE" ? (r.ttc ?? 0) : null,
    state:
      r.status === "EMISE"
        ? invoiceState({ totalTtcCents: r.ttc ?? 0, creditedTtcCents: creditedOf.get(r.id) ?? 0, paidCents: paidOf.get(r.id) ?? 0, dueOn: r.dueOn! }, today)
        : "BROUILLON",
  }));
}
