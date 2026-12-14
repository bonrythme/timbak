import { formatIsoDate, type ThresholdsDtoOut } from "@timbak/shared";

/** Libellés des écrans « Mes chiffres » (T2.4). Affichage seulement : aucun calcul de montant ici. */

export type Gauge = ThresholdsDtoOut["gauges"][number];

const MONTHS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];
const QUARTERS = ["1er trimestre", "2e trimestre", "3e trimestre", "4e trimestre"];

/** « novembre 2026 » ou « 4e trimestre 2026 ». */
export function periodLabel(p: { start: string; end: string }): string {
  const y = p.start.slice(0, 4);
  const m = Number(p.start.slice(5, 7));
  return p.start.slice(0, 7) === p.end.slice(0, 7) ? `${MONTHS[m - 1]} ${y}` : `${QUARTERS[Math.floor((m - 1) / 3)]} ${y}`;
}

export const dueLabel = (dueOn: string) => `avant le ${formatIsoDate(dueOn)}`;

/** Jours de `today` à `date` (négatif si passé). */
export function daysUntil(today: string, date: string): number {
  return Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
}

const ACTIVITIES: Record<string, string> = {
  VENTE: "Ventes de marchandises",
  SERVICES_BIC: "Prestations de services",
  LIBERAL_BNC: "Activité libérale",
  LIBERAL_CIPAV: "Activité libérale",
};
export const activityLabel = (a: string) => ACTIVITIES[a] ?? a;

const CONTRIBUTIONS: Record<string, string> = {
  URSSAF_MICRO: "Cotisations sociales",
  CFP_MICRO: "Formation professionnelle",
  VL_MICRO: "Impôt sur le revenu payé avec les cotisations",
};
export const contributionLabel = (k: string) => CONTRIBUTIONS[k] ?? k;

/** Euros entiers : « 85 000 € ». */
export function wholeEuros(cents: number): string {
  return `${String(Math.round(cents / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, " ")} €`;
}
/** Euros déjà arrondis par le serveur : « 1 235 € ». */
export const euros = (n: number) => `${String(n).replace(/\B(?=(\d{3})+(?!\d))/g, " ")} €`;

export function gaugeTitle(g: Gauge, mixed: boolean): string {
  const base = g.family === "TVA" ? "Franchise de TVA" : "Plafond de la micro-entreprise";
  if (!mixed) return base;
  return `${base} : ${g.scope === "GLOBAL" ? "toute l'activité" : "prestations"}`;
}

/** Ce qui se passe si on dépasse, en une phrase (règles confirmées par Nicolas le 14/12/2026). */
export function thresholdSentence(g: Gauge, year: number, chargesVat = true): string {
  if (g.unavailable === "NON_APPLICABLE") return chargesVat ? "Vous facturez déjà la TVA : ce seuil ne vous concerne pas." : "Pas de TVA dans votre territoire.";
  if (g.unavailable === "SEUIL_INCONNU" || g.baseLimitCents === null) return "Seuil pas encore disponible pour votre territoire.";
  const base = wholeEuros(g.baseLimitCents);
  if (g.family === "MICRO") {
    return g.level === "OK" || g.level === "PROCHE"
      ? `Au-delà de ${base} deux années de suite, vous quittez la micro-entreprise.`
      : `Plafond dépassé cette année : s'il l'est encore en ${year + 1}, vous quitterez la micro-entreprise au 1er janvier ${year + 2}.`;
  }
  const majore = g.majoreLimitCents === null ? "" : wholeEuros(g.majoreLimitCents);
  if (g.level === "DEPASSE_MAJORE") return "Vous devez facturer la TVA dès aujourd'hui.";
  if (g.level === "DEPASSE_BASE") return `Seuil dépassé : vous facturerez la TVA au 1er janvier ${year + 1}, ou dès le jour où vous dépasserez ${majore}.`;
  return `Au-delà de ${base}, vous facturerez la TVA au 1er janvier ${year + 1}. Au-delà de ${majore}, dès le jour du dépassement.`;
}
