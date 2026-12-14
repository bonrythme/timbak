import { findRate } from "../tax-rates/find-rate.js";
import { DOM_REDUCED_TERRITORIES, type ActivityType, type TaxRate, type Territory } from "../tax-rates/schemas.js";
import { urssafPeriod } from "../tax-rates/urssaf-period.js";
import type { LedgerLine } from "./ledger.js";

/*
 * Déclaration URSSAF du micro-entrepreneur (T2.4, ADR-030) : période, échéance, chiffre d'affaires par activité et
 * cotisations. Échéances et arrondis confirmés par Nicolas le 14/12/2026 : le CA se saisit à l'euro le plus proche et
 * les cotisations sont arrondies à l'euro ; on affiche aussi les montants exacts en centimes du livre.
 */

export type DeclarationRhythm = "MENSUELLE" | "TRIMESTRIELLE";
export type MicroActivity = "VENTE" | "SERVICES_BIC" | "LIBERAL_BNC" | "LIBERAL_CIPAV";

export interface MicroSettings {
  territory: Territory;
  microActivity: MicroActivity;
  /** Activité mixte : la vente et une activité de services ou libérale. */
  secondMicroActivity: MicroActivity | null;
  cfpCategory: "ARTISAN" | "COMMERCANT" | "LIBERAL";
  vlOption: boolean;
  activityStart: string | null;
  declarationPeriod: DeclarationRhythm | null;
}

export interface DeclarationPeriod {
  start: string;
  end: string;
  dueOn: string;
}

const pad = (n: number) => String(n).padStart(2, "0");
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** Période qui contient `date` et son échéance : fin du mois suivant la fin de période. */
export function declarationPeriod(date: string, rhythm: DeclarationRhythm): DeclarationPeriod {
  const y = Number(date.slice(0, 4));
  const m = Number(date.slice(5, 7));
  const first = rhythm === "MENSUELLE" ? m : Math.floor((m - 1) / 3) * 3 + 1;
  const last = rhythm === "MENSUELLE" ? m : first + 2;
  const dueY = last === 12 ? y + 1 : y;
  const dueM = last === 12 ? 1 : last + 1;
  return { start: `${y}-${pad(first)}-01`, end: `${y}-${pad(last)}-${pad(lastDay(y, last))}`, dueOn: `${dueY}-${pad(dueM)}-${pad(lastDay(dueY, dueM))}` };
}

/** Première année : la 1re déclaration obéit à un délai minimum de 90 jours après le début d'activité (simple mention). */
export function firstDeclarationDelayApplies(activityStart: string | null, period: { start: string; end: string }): boolean {
  if (!activityStart) return false;
  const d = new Date(`${activityStart}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 90);
  return d.toISOString().slice(0, 10) > period.start;
}

export interface ActivityRevenue {
  activity: MicroActivity;
  exactCents: number;
  /** À recopier dans la case URSSAF : arrondi à l'euro le plus proche. */
  roundedEuros: number;
}

export interface Contribution {
  kind: "URSSAF_MICRO" | "CFP_MICRO" | "VL_MICRO";
  activity: ActivityType;
  rateBp: number;
  baseCents: number;
  /** Calcul exact : arrondi au centime sur la somme de la période (pour ce taux). */
  amountCents: number;
  /** Estimation de ce que l'URSSAF demandera : CA arrondi à l'euro × taux, arrondi à l'euro. */
  roundedEuros: number;
}

export interface DeclarationFigures {
  caByActivity: ActivityRevenue[];
  contributions: Contribution[];
  totalCents: number;
  totalEuros: number;
}

export type DeclarationError = { error: "TAUX_MANQUANT"; tax: Contribution["kind"]; activity: ActivityType; date: string };

/** Arrondi au plus proche, demi vers le haut (valeurs positives). */
const roundDiv = (n: number, d: number) => Number((2n * BigInt(n) + BigInt(d)) / (2n * BigInt(d)));

/** Activité d'une part : une seule activité → elle ; activité mixte → vente pour les biens, l'autre pour les prestations. */
function activityOf(s: MicroSettings, nature: "BIEN" | "SERVICE"): MicroActivity {
  if (!s.secondMicroActivity) return s.microActivity;
  const other = s.microActivity === "VENTE" ? s.secondMicroActivity : s.microActivity;
  return nature === "BIEN" ? "VENTE" : other;
}

/** Chiffre d'affaires et cotisations d'une période, à partir des lignes du livre (dates incluses). */
export function declarationFigures(
  lines: readonly LedgerLine[],
  s: MicroSettings,
  rates: readonly TaxRate[],
  period: { start: string; end: string },
): DeclarationFigures | DeclarationError {
  const activities: MicroActivity[] = s.secondMicroActivity
    ? s.microActivity === "VENTE"
      ? ["VENTE", s.secondMicroActivity]
      : ["VENTE", s.microActivity]
    : [s.microActivity];
  const ca = new Map<MicroActivity, number>(activities.map((a) => [a, 0]));
  // (impôt, activité, taux) → base, dans l'ordre d'apparition.
  const groups = new Map<string, Omit<Contribution, "amountCents" | "roundedEuros">>();
  const add = (kind: Contribution["kind"], activity: ActivityType, rateBp: number, base: number) => {
    const k = `${kind}|${activity}|${rateBp}`;
    const g = groups.get(k) ?? { kind, activity, rateBp, baseCents: 0 };
    g.baseCents += base;
    groups.set(k, g);
  };
  const inPeriod = lines.filter((l) => l.date >= period.start && l.date <= period.end);
  for (const l of inPeriod) {
    const parts: [MicroActivity, number][] = [
      [activityOf(s, "BIEN"), l.byNature.BIEN],
      [activityOf(s, "SERVICE"), l.byNature.SERVICE],
    ];
    // Outre-mer : la période dépend de l'ancienneté ; sans date de début, aucun taux n'est sûr.
    if (!s.activityStart && DOM_REDUCED_TERRITORIES.includes(s.territory)) return { error: "TAUX_MANQUANT", tax: "URSSAF_MICRO", activity: s.microActivity, date: l.date };
    const start = s.activityStart ?? l.date;
    const urssafPer = urssafPeriod(s.territory, start, l.date < start ? start : l.date);
    for (const [activity, amount] of parts) {
      if (amount === 0) continue;
      ca.set(activity, (ca.get(activity) ?? 0) + amount);
      const u = findRate(rates, { tax: "URSSAF_MICRO", territory: s.territory, activityType: activity, period: urssafPer, date: l.date });
      if (!u) return { error: "TAUX_MANQUANT", tax: "URSSAF_MICRO", activity, date: l.date };
      add("URSSAF_MICRO", activity, u.rateBp!, amount);
      if (s.vlOption) {
        const v = findRate(rates, { tax: "VL_MICRO", territory: s.territory, activityType: activity, period: "ALL", date: l.date });
        if (!v) return { error: "TAUX_MANQUANT", tax: "VL_MICRO", activity, date: l.date };
        add("VL_MICRO", activity, v.rateBp!, amount);
      }
    }
    if (l.baseCents !== 0) {
      const c = findRate(rates, { tax: "CFP_MICRO", territory: s.territory, activityType: s.cfpCategory, period: "ALL", date: l.date });
      if (!c) return { error: "TAUX_MANQUANT", tax: "CFP_MICRO", activity: s.cfpCategory, date: l.date };
      add("CFP_MICRO", s.cfpCategory, c.rateBp!, l.baseCents);
    }
  }
  const order: Record<Contribution["kind"], number> = { URSSAF_MICRO: 0, CFP_MICRO: 1, VL_MICRO: 2 };
  const actIdx = (a: ActivityType) => {
    const i = activities.indexOf(a as MicroActivity);
    return i < 0 ? 0 : i;
  };
  const contributions: Contribution[] = [...groups.values()]
    .map((g, i) => ({ g, i }))
    .sort((x, y) => order[x.g.kind] - order[y.g.kind] || actIdx(x.g.activity) - actIdx(y.g.activity) || x.i - y.i)
    .map(({ g }) => {
      const base = Math.max(0, g.baseCents);
      const euros = roundDiv(base, 100);
      return { ...g, baseCents: base, amountCents: roundDiv(base * g.rateBp, 10_000), roundedEuros: roundDiv(euros * g.rateBp, 10_000) };
    });
  return {
    caByActivity: activities.map((a) => {
      const exact = Math.max(0, ca.get(a) ?? 0);
      return { activity: a, exactCents: exact, roundedEuros: roundDiv(exact, 100) };
    }),
    contributions,
    totalCents: contributions.reduce((t, c) => t + c.amountCents, 0),
    totalEuros: contributions.reduce((t, c) => t + c.roundedEuros, 0),
  };
}
