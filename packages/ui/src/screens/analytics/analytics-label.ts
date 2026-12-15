import { formatCents, formatPercentBp, type AnalyticsDto, type InsightsStatus } from "@timbak/shared";

/*
 * T2.6 étape 1 (ADR-036) — textes de l'écran « Analyse d'activité ». Aucun calcul ici : les montants, taux et parts
 * viennent du serveur ; seuls les libellés sont choisis.
 */
type Period = AnalyticsDto["figures"]["period"];
type Change = AnalyticsDto["figures"]["sold"]["change"];

const MONTHS = ["Janvier", "Février", "Mars", "Avril", "Mai", "Juin", "Juillet", "Août", "Septembre", "Octobre", "Novembre", "Décembre"];
const SHORT = ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."];
const QUARTERS = ["1er", "2e", "3e", "4e"];

const day = (d: string) => (d.slice(8) === "01" ? "1er" : String(Number(d.slice(8))));
const month = (d: string) => Number(d.slice(5, 7)) - 1;

export const DISCLAIMER = "Constats préparés par l'assistant à partir de vos chiffres. Ce n'est ni un bilan comptable, ni un conseil fiscal.";
export const SOURCE_NOTE = "Analyse établie à partir des factures émises et des frais enregistrés dans Timbak. Ce n'est ni un bilan comptable, ni un conseil fiscal.";
export const EMPTY = "Pas encore de ventes sur cette période.";
export const STALE = "Vos chiffres ont changé depuis, relancez l'analyse.";
export const ADD_PURCHASE_PRICES = "Ajoutez vos prix d'achat pour voir la marge de vos prochaines factures.";
export const DEPOSITS_NOTE = "Les acomptes sont rattachés aux articles au moment du solde.";
export const DIFFERS_NOTE = "Ce tableau suit les lignes de vos factures : son total peut différer de vos ventes un mois d'acompte ou de solde.";
export const KEEP_PROOFS = "Gardez vos justificatifs 10 ans.";
export const CONCENTRATION = "Une grande part de vos ventes vient de quelques clients";
export const DROP = "Vos ventes de ce mois sont nettement plus basses que celles des 3 mois d'avant.";
export const WITHOUT_INVOICE = "Ventes sans facture";
export const AFTER_DIRECT = "Après achats et sous-traitance";
export const AFTER_ALL = "Après tous vos frais";
export const RISING = "Frais en hausse";
export const PROVISIONAL = "(provisoire)";
export const NO_EXPENSES = "Ajoutez vos frais pour voir ce qu'il vous reste : importez un relevé, ou ajoutez un frais.";

/** « Payé le jour même », « Payé en 1 jour en moyenne », « Payé en 18 jours en moyenne » (sur n factures). */
export function delayLabel(days: number | null, count: number): string {
  if (days === null) return "Délai de paiement : —";
  const on = `(sur ${count} facture${count > 1 ? "s" : ""})`;
  if (days === 0) return `Payé le jour même ${on}`;
  return `Payé en ${days} jour${days > 1 ? "s" : ""} en moyenne ${on}`;
}
export const toClassifyLabel = (t: { count: number; cents: number }) => `${t.count} frais à classer (${formatCents(t.cents)})`;
export const vatUnknownLabel = (cents: number) => `Dont ${formatCents(cents)} comptés TTC, TVA à préciser.`;

/** « +12 % vs 1er–14 nov. », « nouveau », ou rien. */
export function changeLabel(c: Change, cmp: Period): string | null {
  if (c === null) return null;
  if (c.kind === "NOUVEAU") return "nouveau";
  const sameMonth = cmp.start.slice(0, 7) === cmp.end.slice(0, 7);
  const span = sameMonth ? `${day(cmp.start)}–${day(cmp.end)} ${SHORT[month(cmp.end)]}` : `${day(cmp.start)} ${SHORT[month(cmp.start)]}–${day(cmp.end)} ${SHORT[month(cmp.end)]}`;
  return `${c.bp > 0 ? "+" : ""}${formatPercentBp(c.bp)} vs ${span}`;
}

/** « 3 acceptés sur 5 (60 %) », ou « Aucun devis signé ». */
export function quotesLabel(q: { signed: number; accepted: number; rateBp: number | null }): string {
  if (q.signed === 0) return "Aucun devis signé";
  return `${q.accepted} accepté${q.accepted > 1 ? "s" : ""} sur ${q.signed}${q.rateBp !== null ? ` (${formatPercentBp(q.rateBp)})` : ""}`;
}
/** « vos 3 premiers clients : 64 % » (moins de 3 clients : leur nombre). */
export const topShareLabel = (clients: number, bp: number) => (clients === 1 ? `votre 1er client : ${formatPercentBp(bp)}` : `vos ${Math.min(3, clients)} premiers clients : ${formatPercentBp(bp)}`);
export const coverageLabel = (bp: number) => `marge calculée sur ${formatPercentBp(bp)} de vos ventes`;
export const estimatedLabel = (bp: number | null) => (bp && bp > 0 ? `dont ${formatPercentBp(bp)} au prix d'achat actuel du catalogue` : null);
export const missingLabel = (m: "NON_RENSEIGNE" | "UNITE_DIFFERENTE") => (m === "NON_RENSEIGNE" ? "prix d'achat non renseigné" : "prix d'achat non comparable (unité différente)");

export const soldTitle = (chargesVat: boolean) => (chargesVat ? "Vos ventes HT" : "Vos recettes");
export const cashedTitle = (chargesVat: boolean) => (chargesVat ? "Encaissé (TTC)" : "Encaissé");
export const exportLabel = (hasAccountant: boolean) => (hasAccountant ? "Exporter pour mon comptable" : "Exporter (PDF / tableur)");
export const analyseButton = (kind: Period["kind"]) => (kind === "MOIS" ? "Analyser mon mois" : "Analyser mon dernier mois");

export function periodTitle(p: Period, inProgress: boolean): string {
  const y = p.start.slice(0, 4);
  const base = p.kind === "MOIS" ? `${MONTHS[month(p.start)]} ${y}` : `${QUARTERS[Math.floor(month(p.start) / 3)]} trimestre ${y}`;
  return inProgress ? `${base} (en cours)` : base;
}

const pad = (n: number) => String(n).padStart(2, "0");
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
function shift(today: string, back: number): [number, number] {
  const t = Number(today.slice(0, 4)) * 12 + month(today) - back;
  return [Math.floor(t / 12), t % 12];
}

/** Les 12 derniers mois, du plus récent au plus ancien (aujourd'hui au fuseau du territoire). */
export function monthChoices(today: string): Period[] {
  return Array.from({ length: 12 }, (_, i) => {
    const [y, m] = shift(today, i);
    return { kind: "MOIS" as const, start: `${y}-${pad(m + 1)}-01`, end: `${y}-${pad(m + 1)}-${lastDay(y, m)}` };
  });
}

/** Les 4 derniers trimestres, du plus récent au plus ancien. */
export function quarterChoices(today: string): Period[] {
  return Array.from({ length: 4 }, (_, i) => {
    const [y, m] = shift(today, i * 3 + (month(today) % 3));
    const end = m + 2;
    return { kind: "TRIMESTRE" as const, start: `${y}-${pad(m + 1)}-01`, end: `${y}-${pad(end + 1)}-${lastDay(y, end)}` };
  });
}

export function insightsMessage(s: Exclude<InsightsStatus, "OK">): string {
  switch (s) {
    case "BUDGET":
      return "L'assistant a atteint son plafond du mois ; vos chiffres et exports restent disponibles.";
    case "PAS_DE_CONSTAT":
      return "Pas de constat possible pour ce mois. Vos chiffres restent ci-dessus.";
    case "EN_COURS":
      return "Analyse déjà en cours, patientez quelques secondes.";
    case "VIDE":
      return EMPTY;
    default:
      return "Analyse indisponible pour l'instant.";
  }
}
