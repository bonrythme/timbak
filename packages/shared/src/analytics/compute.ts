import type { LineNature } from "../invoices/constants.js";
import { buildLedger } from "../micro/ledger.js";
import type { CountedCategory } from "../expenses/categories.js";
import { summarizeExpenses, type ExpenseRow } from "../expenses/register.js";
import type { AnalyticsFacts, FactDoc, FactLine } from "./facts.js";
import { comparisonPeriod, inProgress, monthsEnding, previousMonths, within, type AnalyticsPeriod } from "./period.js";
import { mulDivRound } from "./round.js";

/*
 * T2.6 étape 1 (ADR-036) — chiffres de l'analyse d'activité, au centime, par du code (CLAUDE.md §3 r.4). L'assistant ne
 * reçoit que ce résultat. Deux bases, dites à l'écran : « vendu » = totaux figés des pièces (une facture de solde compte
 * son net) ; articles = lignes des factures et avoirs de facture (un solde porte les travaux, un acompte aucun article).
 */

export type CostMissing = "NON_RENSEIGNE" | "UNITE_DIFFERENTE";
export type LineCost = { cents: number; estimated: boolean } | { none: CostMissing };

/** Coût d'une ligne (signe : +1 facture, −1 avoir) : prix figé, ou estimation au prix actuel pour une ligne non figée. */
export function lineCost(l: FactLine, sign: 1 | -1): LineCost {
  let price: number | null;
  let estimated = false;
  if (l.costFrozen) {
    price = l.purchasePriceHtCents;
    if (price === null) return { none: "NON_RENSEIGNE" };
  } else {
    if (l.catalogItemId === null || l.currentPurchaseCents === null) return { none: "NON_RENSEIGNE" };
    if (l.itemUnit !== l.unit) return { none: "UNITE_DIFFERENTE" };
    price = l.currentPurchaseCents;
    estimated = true;
  }
  return { cents: sign * mulDivRound(price, l.qtyMilli, 1_000), estimated };
}

export type Change = { kind: "BP"; bp: number } | { kind: "NOUVEAU" } | null;
export interface ClientRow {
  key: string;
  name: string;
  htCents: number;
}
export interface ItemRow {
  key: string;
  label: string;
  nature: LineNature;
  salesCents: number;
  /** Ventes des lignes dont le coût est connu. */
  coveredCents: number;
  /** Marge des lignes dont le coût est connu ; null si aucune. */
  marginCents: number | null;
  estimated: boolean;
  /** Raison pour laquelle une partie des lignes n'a pas de coût. */
  missing: CostMissing | null;
}
export interface NatureTotals {
  salesCents: number;
  coveredCents: number;
  marginCents: number;
}
export interface MonthFigures {
  period: AnalyticsPeriod;
  soldHtCents: number;
  cashedTtcCents: number;
  marginCents: number;
  coverageBp: number | null;
  /** T2.6 étape 2 : frais classés du mois, ventes moins frais, frais encore à classer. */
  expensesCents: number;
  afterAllCents: number;
  incomplete: boolean;
}
export interface ExpenseCategoryFigures {
  category: CountedCategory;
  cents: number;
  /** Variation contre la moyenne des 3 mois finis d'avant (trimestre : le trimestre d'avant) ; null si non comparable. */
  changeBp: number | null;
  rising: boolean;
}
export interface ExpenseFigures {
  hasSources: boolean;
  byCategory: ExpenseCategoryFigures[];
  directCents: number;
  totalCents: number;
  afterDirectCents: number;
  afterAllCents: number;
  toClassify: { count: number; cents: number };
  vatUnknownCents: number;
}
export interface ActivityFigures {
  period: AnalyticsPeriod;
  inProgress: boolean;
  sold: { htCents: number; ttcCents: number; previousHtCents: number; change: Change; comparison: AnalyticsPeriod };
  cashedTtcCents: number;
  clients: { rows: ClientRow[]; others: { count: number; htCents: number } | null; withoutInvoiceHtCents: number; top3ShareBp: number | null; concentrationAlert: boolean };
  items: {
    rows: ItemRow[];
    byNature: Record<LineNature, NatureTotals>;
    linesTotalCents: number;
    coveredCents: number;
    estimatedCents: number;
    marginCents: number;
    marginRateBp: number | null;
    coverageBp: number | null;
    estimatedBp: number | null;
    top: { label: string; marginCents: number | null } | null;
    /** Le total des lignes diffère des ventes des pièces (acompte, solde) : une note l'explique. */
    differsFromSold: boolean;
  };
  quotes: { signed: number; accepted: number; refused: number; pending: number; rateBp: number | null };
  collection: { avgDays: number | null; count: number };
  months: MonthFigures[];
  dropAlert: boolean;
  expenses: ExpenseFigures;
}

export const FREE_LINES_KEY = "LIBRE";
export const FREE_LINES_LABEL = "Lignes sans article du catalogue";
export const WITHOUT_INVOICE_LABEL = "Ventes sans facture";
const TOP_CLIENTS = 10;
const CONCENTRATION_BP = 5_000;
/** Retouche du 15/12 (Nicolas) : alerte de dépendance seulement à partir de 4 clients actifs sur la période. */
const MIN_CLIENTS_FOR_ALERT = 4;
const DROP_FLOOR_CENTS = 100_000;
const DROP_RATIO_BP = 7_000;
const MIN_QUOTES_FOR_RATE = 3;

const sign = (d: FactDoc): 1 | -1 => (d.kind === "AVOIR" ? -1 : 1);
const bp = (num: number, den: number): number => mulDivRound(num, 10_000, den);

/** Recettes sans facture : base du livre (HT si TVA, montant sinon), par date. */
function receiptBases(f: AnalyticsFacts): { date: string; baseCents: number }[] {
  return buildLedger(
    f.movements.filter((m) => m.invoiceId === null),
    f.ledgerInvoices,
  ).map((l) => ({ date: l.date, baseCents: l.baseCents }));
}

function soldOf(f: AnalyticsFacts, receipts: { date: string; baseCents: number }[], p: Pick<AnalyticsPeriod, "start" | "end">) {
  let ht = 0;
  let ttc = 0;
  for (const d of f.docs) {
    if (!within(d.issuedOn, p)) continue;
    ht += sign(d) * d.totalHtCents;
    ttc += sign(d) * d.totalTtcCents;
  }
  const docsHt = ht;
  let withoutInvoice = 0;
  for (const r of receipts) if (within(r.date, p)) withoutInvoice += r.baseCents;
  const withoutInvoiceTtc = f.movements.filter((m) => m.invoiceId === null && within(m.date, p)).reduce((s, m) => s + m.amountCents, 0);
  return { htCents: ht + withoutInvoice, ttcCents: ttc + withoutInvoiceTtc, docsHtCents: docsHt, withoutInvoiceHtCents: withoutInvoice };
}

const cashedOf = (f: AnalyticsFacts, p: Pick<AnalyticsPeriod, "start" | "end">) => f.movements.reduce((s, m) => (within(m.date, p) ? s + m.amountCents : s), 0);

function itemsOf(f: AnalyticsFacts, p: Pick<AnalyticsPeriod, "start" | "end">) {
  const docs = new Map(f.docs.filter((d) => within(d.issuedOn, p) && (d.kind === "FACTURE" || (d.kind === "AVOIR" && d.creditedKind === "FACTURE"))).map((d) => [d.id, d]));
  const rows = new Map<string, ItemRow>();
  const byNature: Record<LineNature, NatureTotals> = { BIEN: { salesCents: 0, coveredCents: 0, marginCents: 0 }, SERVICE: { salesCents: 0, coveredCents: 0, marginCents: 0 } };
  let total = 0;
  let covered = 0;
  let estimated = 0;
  let margin = 0;
  for (const l of f.lines) {
    const d = docs.get(l.docId);
    if (!d) continue;
    const s = sign(d);
    const sales = s * l.lineTotalCents;
    const key = l.catalogItemId ?? FREE_LINES_KEY;
    const row = rows.get(key) ?? { key, label: l.catalogItemId ? (l.itemLabel ?? l.label) : FREE_LINES_LABEL, nature: l.nature, salesCents: 0, coveredCents: 0, marginCents: null, estimated: false, missing: null };
    row.salesCents += sales;
    total += sales;
    byNature[l.nature].salesCents += sales;
    const c = lineCost(l, s);
    if ("none" in c) {
      row.missing ??= c.none;
    } else {
      row.coveredCents += sales;
      row.marginCents = (row.marginCents ?? 0) + sales - c.cents;
      row.estimated ||= c.estimated;
      covered += sales;
      margin += sales - c.cents;
      if (c.estimated) estimated += sales;
      byNature[l.nature].coveredCents += sales;
      byNature[l.nature].marginCents += sales - c.cents;
    }
    rows.set(key, row);
  }
  const sorted = [...rows.values()].sort((a, b) => {
    if ((a.marginCents === null) !== (b.marginCents === null)) return a.marginCents === null ? 1 : -1;
    if (a.marginCents !== null && b.marginCents !== null && a.marginCents !== b.marginCents) return b.marginCents - a.marginCents;
    return b.salesCents - a.salesCents;
  });
  const first = sorted[0];
  return {
    rows: sorted,
    byNature,
    linesTotalCents: total,
    coveredCents: covered,
    estimatedCents: estimated,
    marginCents: margin,
    // Avoir seul, ou rien de couvert : pas de taux (jamais une fausse marge).
    marginRateBp: covered > 0 ? bp(margin, covered) : null,
    coverageBp: total > 0 ? Math.min(10_000, Math.max(0, bp(covered, total))) : null,
    estimatedBp: total > 0 && estimated > 0 ? Math.min(10_000, bp(estimated, total)) : null,
    top: first ? { label: first.label, marginCents: first.marginCents } : null,
  };
}

function clientsOf(f: AnalyticsFacts, p: AnalyticsPeriod, soldHt: number, withoutInvoiceHtCents: number): ActivityFigures["clients"] {
  const byKey = new Map<string, ClientRow & { last: string }>();
  for (const d of f.docs) {
    if (!within(d.issuedOn, p)) continue;
    const r = byKey.get(d.clientKey) ?? { key: d.clientKey, name: d.clientName, htCents: 0, last: d.issuedOn };
    r.htCents += sign(d) * d.totalHtCents;
    // Le nom de la pièce la plus récente de la période (copie figée).
    if (d.issuedOn >= r.last) {
      r.name = d.clientName;
      r.last = d.issuedOn;
    }
    byKey.set(d.clientKey, r);
  }
  const all = [...byKey.values()].map(({ last: _l, ...r }) => r).sort((a, b) => b.htCents - a.htCents || a.name.localeCompare(b.name, "fr"));
  const rest = all.slice(TOP_CLIENTS);
  const top3 = all.slice(0, 3).reduce((s, r) => s + r.htCents, 0);
  const top3ShareBp = soldHt > 0 && all.length > 0 ? bp(top3, soldHt) : null;
  return {
    rows: all.slice(0, TOP_CLIENTS),
    others: rest.length > 0 ? { count: rest.length, htCents: rest.reduce((s, r) => s + r.htCents, 0) } : null,
    withoutInvoiceHtCents,
    top3ShareBp,
    concentrationAlert: top3ShareBp !== null && top3ShareBp > CONCENTRATION_BP && all.filter((r) => r.htCents > 0).length >= MIN_CLIENTS_FOR_ALERT,
  };
}

function quotesOf(f: AnalyticsFacts, p: AnalyticsPeriod): ActivityFigures["quotes"] {
  let signed = 0;
  let accepted = 0;
  let refused = 0;
  for (const q of f.quotes) {
    if (!within(q.signedOn, p) || q.status === "REMPLACE" || q.status === "BROUILLON") continue;
    signed++;
    if (q.status === "ACCEPTE" || (q.status === "ANNULE" && q.acceptedOn !== null)) accepted++;
    else if (q.status === "REFUSE") refused++;
  }
  return { signed, accepted, refused, pending: signed - accepted - refused, rateBp: signed >= MIN_QUOTES_FOR_RATE ? bp(accepted, signed) : null };
}

const days = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

function collectionOf(f: AnalyticsFacts, p: AnalyticsPeriod): ActivityFigures["collection"] {
  const hits = f.paid.filter((x) => within(x.lastPaidOn, p));
  if (hits.length === 0) return { avgDays: null, count: 0 };
  const sum = hits.reduce((s, x) => s + days(x.issuedOn, x.lastPaidOn), 0);
  return { avgDays: mulDivRound(sum, 1, hits.length), count: hits.length };
}

function change(cur: number, prev: number): Change {
  if (prev > 0) return { kind: "BP", bp: bp(cur - prev, prev) };
  return cur > 0 ? { kind: "NOUVEAU" } : null;
}

/** Ventes HT (pièces + recettes sans facture), encaissé et marge connue d'une période quelconque. */
const CHANGE_FLOOR_CENTS = 5_000;
const RISING_BP = 3_000;

/** Frais par catégorie avec leur variation ; rien de comparé sur une période en cours ou incomplète. */
function expensesOf(f: AnalyticsFacts, p: AnalyticsPeriod, today: string, soldHtCents: number): ExpenseFigures {
  const rows: readonly ExpenseRow[] = f.expenses ?? [];
  const cur = summarizeExpenses(rows, p);
  const finished = !inProgress(p, today) && today > p.end;
  const refs = p.kind === "MOIS" ? previousMonths(p, 3) : [comparisonPeriod(p, today)];
  const refSums = refs.map((r) => ({ s: summarizeExpenses(rows, r), any: rows.some((x) => x.on >= r.start && x.on <= r.end) }));
  const comparable = finished && cur.toClassify.count === 0 && refSums.every((r) => r.any && r.s.toClassify.count === 0);
  const byCategory = [...cur.byCategory].map(([category, cents]) => {
    let changeBp: number | null = null;
    if (comparable) {
      const sum = refSums.reduce((s, r) => s + (r.s.byCategory.get(category) ?? 0), 0);
      // Moyenne = somme ÷ nombre de périodes ; variation = (actuel × n − somme) ÷ somme.
      if (sum >= CHANGE_FLOOR_CENTS * refs.length) changeBp = mulDivRound(cents * refs.length - sum, 10_000, sum);
    }
    return { category, cents, changeBp, rising: changeBp !== null && changeBp > RISING_BP };
  });
  return {
    hasSources: f.expenseSources ?? rows.length > 0,
    byCategory,
    directCents: cur.directCents,
    totalCents: cur.totalCents,
    afterDirectCents: soldHtCents - cur.directCents,
    afterAllCents: soldHtCents - cur.totalCents,
    toClassify: cur.toClassify,
    vatUnknownCents: cur.vatUnknownCents,
  };
}

export function periodTotals(f: AnalyticsFacts, p: Pick<AnalyticsPeriod, "start" | "end">) {
  const receipts = receiptBases(f);
  const s = soldOf(f, receipts, p);
  const it = itemsOf(f, p);
  return { soldHtCents: s.htCents, cashedTtcCents: cashedOf(f, p), marginCents: it.marginCents, coverageBp: it.coverageBp };
}

export function computeAnalytics(f: AnalyticsFacts, p: AnalyticsPeriod, today: string): ActivityFigures {
  const receipts = receiptBases(f);
  const cur = soldOf(f, receipts, p);
  const cmp = comparisonPeriod(p, today);
  const prev = soldOf(f, receipts, cmp);
  const items = itemsOf(f, p);
  const months = monthsEnding(p.end, 12).map((m) => {
    const it = itemsOf(f, m);
    const sold = soldOf(f, receipts, m).htCents;
    const ex = summarizeExpenses(f.expenses ?? [], m);
    return { period: m, soldHtCents: sold, cashedTtcCents: cashedOf(f, m), marginCents: it.marginCents, coverageBp: it.coverageBp, expensesCents: ex.totalCents, afterAllCents: sold - ex.totalCents, incomplete: ex.toClassify.count > 0 };
  });
  const running = inProgress(p, today);
  let dropAlert = false;
  if (p.kind === "MOIS" && !running && today > p.end) {
    const before = previousMonths(p, 3).map((m) => soldOf(f, receipts, m).htCents);
    const sum = before.reduce((s, x) => s + x, 0);
    // moyenne > 1 000 € et mois < 70 % de la moyenne, en entiers : 3 × mois × 10 000 < somme × 7 000.
    dropAlert = sum > 3 * DROP_FLOOR_CENTS && cur.htCents * 3 * 10_000 < sum * DROP_RATIO_BP;
  }
  return {
    period: p,
    inProgress: running,
    sold: { htCents: cur.htCents, ttcCents: cur.ttcCents, previousHtCents: prev.htCents, change: change(cur.htCents, prev.htCents), comparison: cmp },
    cashedTtcCents: cashedOf(f, p),
    clients: clientsOf(f, p, cur.htCents, cur.withoutInvoiceHtCents),
    items: { ...items, differsFromSold: items.linesTotalCents !== cur.docsHtCents },
    quotes: quotesOf(f, p),
    collection: collectionOf(f, p),
    months,
    dropAlert,
    expenses: expensesOf(f, p, today, cur.htCents),
  };
}
