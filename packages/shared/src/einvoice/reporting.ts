import type { InvoiceKind, LineNature } from "../invoices/constants.js";
import type { Territory } from "../tax-rates/schemas.js";
import { TERRITORY_TIMEZONE } from "../dates/local-date.js";
import { bpToPercent, centsToDecimal } from "./outgoing.js";

/*
 * Déclarations à l'administration par la plateforme (T2.4 étape 3c, ADR-034) : totaux par jour des ventes aux
 * particuliers (factures et recettes sans facture) et des encaissements de prestations. Calculés par le code à
 * partir des totaux figés, jamais par l'assistant. Montants en centimes, texte envoyé par `centsToDecimal`.
 */

/** Premier jour où les ventes aux particuliers sont transmises (obligation au 01/09/2027). */
export const REPORTING_START = "2027-09-01";

/** Rien avant l'obligation ni avant la première activation du branchement ; null si jamais activé. */
export function reportingFloor(firstActiveOn: string | null): string | null {
  if (!firstActiveOn) return null;
  return firstActiveOn > REPORTING_START ? firstActiveOn : REPORTING_START;
}

const DOM_BY_PREFIX: Record<string, Territory> = { "971": "GUADELOUPE", "972": "MARTINIQUE", "973": "GUYANE", "974": "REUNION", "976": "MAYOTTE" };
/** Collectivités d'outre-mer et terres australes : hors du champ de la TVA française. */
const COM_PREFIXES = new Set(["975", "977", "978", "984", "986", "987", "988"]);
/** Saint-Barthélemy et Saint-Martin : codes postaux en 971 mais collectivités hors TVA (art. 294 CGI, Nicolas 14/12). */
const COM_POSTAL_CODES = new Set(["97133", "97150"]);

/** Territoire d'un code postal français ; null si vide ou mal formé. */
export function territoryOfPostalCode(cp: string | null): Territory | "HORS_TVA" | null {
  const v = (cp ?? "").trim();
  if (!/^\d{5}$/.test(v)) return null;
  const p = v.slice(0, 3);
  if (COM_PREFIXES.has(p) || COM_POSTAL_CODES.has(v)) return "HORS_TVA";
  return DOM_BY_PREFIX[p] ?? "FR_METRO";
}

export type ReportScope = "DECLAREE" | "ETRANGER" | "PROFESSIONNEL" | "TYPE_A_PRECISER" | "CODE_POSTAL_A_COMPLETER" | "AUCUNE";

/** Où va une vente, d'après la copie figée du client (pas la fiche du jour). */
export function reportScope(i: {
  orgTerritory: Territory;
  clientKind: "PARTICULIER" | "PROFESSIONNEL" | null;
  clientCountry: string;
  clientPostalCode: string | null;
  platformRejected: boolean;
}): ReportScope {
  if (i.orgTerritory === "GUYANE" || i.orgTerritory === "MAYOTTE") return "AUCUNE";
  if (i.platformRejected) return "AUCUNE";
  if (i.clientCountry !== "FR") return "ETRANGER";
  if (i.clientKind === null) return "TYPE_A_PRECISER";
  if (i.clientKind === "PROFESSIONNEL") return "PROFESSIONNEL";
  const t = territoryOfPostalCode(i.clientPostalCode);
  if (t === null) return "CODE_POSTAL_A_COMPLETER";
  if (t === "HORS_TVA" || t !== i.orgTerritory) return "ETRANGER";
  return "DECLAREE";
}

/** Répartit `total` (signe conservé) au prorata de `weights` (positifs), plus fort reste, ex aequo au premier. */
function allocate(total: number, weights: number[]): number[] {
  const sum = weights.reduce((s, w) => s + w, 0);
  if (sum <= 0) throw new Error("allocate : poids nuls");
  const sign = total < 0 ? -1 : 1;
  const abs = Math.abs(total);
  const raw = weights.map((w) => (abs * w) / sum);
  const out = raw.map(Math.floor);
  let left = abs - out.reduce((s, x) => s + x, 0);
  const order = raw.map((r, i) => ({ i, rem: r - Math.floor(r) })).sort((a, b) => b.rem - a.rem || a.i - b.i);
  for (const { i } of order) {
    if (left <= 0) break;
    out[i]! += 1;
    left -= 1;
  }
  return out.map((x) => sign * x + 0);
}

export type ReportCategory = "TLB1" | "TPS1";
export type NaturePart = { category: ReportCategory; vatBp: number; htCents: number; vatCents: number };
const CATEGORY: Record<LineNature, ReportCategory> = { BIEN: "TLB1", SERVICE: "TPS1" };

/**
 * Totaux figés d'une facture par taux, répartis entre biens et prestations au prorata du HT des lignes de ce taux
 * (lignes de travaux, positives) ; somme des parts = totaux du taux au centime.
 */
export function splitByNature(rates: { vatBp: number; htCents: number; vatCents: number }[], lines: { vatBp: number; nature: LineNature; htCents: number }[]): NaturePart[] {
  const out: NaturePart[] = [];
  for (const r of rates) {
    // Taux à zéro (ligne offerte) : rien à déclarer à ce taux.
    if (r.htCents === 0 && r.vatCents === 0) continue;
    const sum = (f: (l: (typeof lines)[number]) => number) =>
      (["BIEN", "SERVICE"] as const).map((n) => lines.filter((l) => l.vatBp === r.vatBp && l.nature === n).reduce((s, l) => s + f(l), 0));
    let weights = sum((l) => Math.max(l.htCents, 0));
    // Aucune ligne positive à ce taux : la valeur des lignes du taux, quel que soit leur signe.
    if (weights[0]! + weights[1]! === 0) weights = sum((l) => Math.abs(l.htCents));
    if (weights[0]! + weights[1]! === 0) throw new Error(`splitByNature : aucune ligne au taux ${r.vatBp}`);
    const ht = allocate(r.htCents, weights);
    const vat = allocate(r.vatCents, weights);
    (["BIEN", "SERVICE"] as const).forEach((n, k) => {
      if (weights[k]! > 0) out.push({ category: CATEGORY[n], vatBp: r.vatBp, htCents: ht[k]!, vatCents: vat[k]! });
    });
  }
  return out;
}

/**
 * Part d'un encaissement à déclarer : prorata du TTC de chaque part, plus fort reste ; seules les prestations
 * comptent (un acompte : toutes ses parts). Signe du paiement conservé (annulation, remboursement).
 */
export function paymentShares(amountCents: number, invoice: { kind: InvoiceKind; parts: NaturePart[] }): { vatBp: number; amountCents: number }[] {
  if (invoice.parts.length === 0 || amountCents === 0) return [];
  const weights = invoice.parts.map((p) => Math.abs(p.htCents + p.vatCents));
  if (weights.every((w) => w === 0)) return [];
  const shares = allocate(amountCents, weights);
  const byRate = new Map<number, number>();
  invoice.parts.forEach((p, k) => {
    if (invoice.kind !== "ACOMPTE" && p.category !== "TPS1") return;
    byRate.set(p.vatBp, (byRate.get(p.vatBp) ?? 0) + shares[k]!);
  });
  return [...byRate].filter(([, a]) => a !== 0).map(([vatBp, a]) => ({ vatBp, amountCents: a }));
}

/** Recette sans facture : en franchise tout est HT (taux 0) ; sinon TVA tirée du TTC. */
export function recetteParts(amountCents: number, vatBp: number | null, nature: LineNature): NaturePart[] {
  if (vatBp === null || vatBp === 0) return [{ category: CATEGORY[nature], vatBp: 0, htCents: amountCents, vatCents: 0 }];
  const sign = amountCents < 0 ? -1 : 1;
  const ht = Math.round((Math.abs(amountCents) * 10_000) / (10_000 + vatBp));
  return [{ category: CATEGORY[nature], vatBp, htCents: sign * ht + 0, vatCents: sign * (Math.abs(amountCents) - ht) + 0 }];
}

export type TransactionItem = NaturePart & { day: string };
export type PaymentItem = { day: string; vatBp: number; amountCents: number };
export type B2cTransactionBody = {
  date: string;
  category_code: ReportCategory;
  currency: "EUR";
  role_code: "SE";
  tax_exclusive_amount: string;
  tax_total: string;
  tax_subtotals: { tax_percent: string; taxable_amount: string; tax_total: string }[];
};
export type B2cPaymentBody = { date: string; subtotals: { tax_percent: string; amount: string; currency_code: "EUR" }[] };

/** Un total par jour et par catégorie, sous-totaux par taux ; lignes et jours à zéro retirés. */
export function dailyTransactions(items: TransactionItem[]): B2cTransactionBody[] {
  const groups = new Map<string, Map<number, { ht: number; vat: number }>>();
  for (const it of items) {
    const key = `${it.day}|${it.category}`;
    const g = groups.get(key) ?? new Map<number, { ht: number; vat: number }>();
    const s = g.get(it.vatBp) ?? { ht: 0, vat: 0 };
    s.ht += it.htCents;
    s.vat += it.vatCents;
    g.set(it.vatBp, s);
    groups.set(key, g);
  }
  const out: B2cTransactionBody[] = [];
  for (const key of [...groups.keys()].sort()) {
    const [date, category] = key.split("|") as [string, ReportCategory];
    const subs = [...groups.get(key)!].filter(([, s]) => s.ht !== 0 || s.vat !== 0).sort((a, b) => b[0] - a[0]);
    if (subs.length === 0) continue;
    out.push({
      date,
      category_code: category,
      currency: "EUR",
      role_code: "SE",
      tax_exclusive_amount: centsToDecimal(subs.reduce((t, [, s]) => t + s.ht, 0)),
      tax_total: centsToDecimal(subs.reduce((t, [, s]) => t + s.vat, 0)),
      tax_subtotals: subs.map(([bp, s]) => ({ tax_percent: bpToPercent(bp), taxable_amount: centsToDecimal(s.ht), tax_total: centsToDecimal(s.vat) })),
    });
  }
  return out;
}

/** Encaissements par jour et par taux ; montants et jours à zéro retirés. */
export function dailyPayments(items: PaymentItem[]): B2cPaymentBody[] {
  const groups = new Map<string, Map<number, number>>();
  for (const it of items) {
    const g = groups.get(it.day) ?? new Map<number, number>();
    g.set(it.vatBp, (g.get(it.vatBp) ?? 0) + it.amountCents);
    groups.set(it.day, g);
  }
  const out: B2cPaymentBody[] = [];
  for (const date of [...groups.keys()].sort()) {
    const subs = [...groups.get(date)!].filter(([, a]) => a !== 0).sort((a, b) => b[0] - a[0]);
    if (subs.length === 0) continue;
    out.push({ date, subtotals: subs.map(([bp, a]) => ({ tax_percent: bpToPercent(bp), amount: centsToDecimal(a), currency_code: "EUR" })) });
  }
  return out;
}

export type VatRegimeCode = "monthly" | "quarterly" | "vat_exemption";

/** Régime de TVA à déclarer à la plateforme : franchise → exonération ; sinon le rythme choisi ; null s'il manque. */
export function vatRegimeFor(s: { chargesVat: boolean; vatPeriod: "MENSUELLE" | "TRIMESTRIELLE" | null }): VatRegimeCode | null {
  if (!s.chargesVat) return "vat_exemption";
  if (s.vatPeriod === "MENSUELLE") return "monthly";
  if (s.vatPeriod === "TRIMESTRIELLE") return "quarterly";
  return null;
}

/** Heure des déclarations de la nuit : entre 01:00 et 01:59, heure du territoire de l'entreprise (ADR-028). */
export function isReportHour(now: Date, territory: Territory): boolean {
  const h = new Intl.DateTimeFormat("en-GB", { timeZone: TERRITORY_TIMEZONE[territory], hour: "2-digit", hourCycle: "h23" }).format(now);
  return Number(h) === 1;
}

export interface ReportingPeriod {
  start: string;
  end: string;
  /** Dates entre lesquelles la plateforme transmet la période à l'administration. */
  sendWindow: { from: string; to: string };
}

const pad = (n: number) => String(n).padStart(2, "0");
const monthStart = (y: number, m: number) => `${y}-${pad(m)}-01`;
/** Dernier jour du mois `m` (1-12) de l'année `y`. */
const monthEnd = (y: number, m: number) => `${y}-${pad(m)}-${pad(new Date(Date.UTC(y, m, 0)).getUTCDate())}`;
const nextMonth = (y: number, m: number): [number, number] => (m === 12 ? [y + 1, 1] : [y, m + 1]);

/**
 * Périodes affichées dans « Mes déclarations », de la plus récente à la plus ancienne, entre le plancher `from` et
 * `to` (dates locales). Franchise : bimestres civils, transmis du 25 à la fin du mois suivant. Trimestriel et mensuel :
 * mois, tout est transmis au plus tard le 10 du mois suivant (le mensuel envoie aussi par dizaine de jours : la
 * plateforme s'en charge, l'écran montre le mois).
 */
export function reportingPeriods(regime: VatRegimeCode, from: string, to: string): ReportingPeriod[] {
  if (from > to) return [];
  const out: ReportingPeriod[] = [];
  let y = Number(from.slice(0, 4));
  let m = Number(from.slice(5, 7));
  const span = regime === "vat_exemption" ? 2 : 1;
  if (span === 2 && m % 2 === 0) m -= 1;
  while (monthStart(y, m) <= to) {
    let [ey, em] = [y, m];
    if (span === 2) [ey, em] = nextMonth(y, m);
    const [wy, wm] = nextMonth(ey, em);
    const start = monthStart(y, m) < from ? from : monthStart(y, m);
    out.push({
      start,
      end: monthEnd(ey, em),
      sendWindow: span === 2 ? { from: `${wy}-${pad(wm)}-25`, to: monthEnd(wy, wm) } : { from: monthStart(wy, wm), to: `${wy}-${pad(wm)}-10` },
    });
    [y, m] = nextMonth(ey, em);
  }
  return out.reverse();
}
