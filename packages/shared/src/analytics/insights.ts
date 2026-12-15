import { categoryLabel } from "../expenses/categories.js";
import { z } from "zod";
import { formatCents } from "../quotes/format.js";
import type { Territory } from "../tax-rates/schemas.js";
import type { ActivityFigures, Change } from "./compute.js";
import type { AnalyticsPeriod } from "./period.js";
import { mulDivRound } from "./round.js";

/*
 * T2.6 étape 1 (ADR-036) — « Analyser mon mois » : ce que l'assistant reçoit (chiffres déjà calculés et formatés, aucun
 * nom de client), le format imposé de sa réponse, et la garde « zéro calcul » sur les nombres qu'il écrit.
 */

export const INSIGHT_SEVERITIES = ["ok", "attention", "alert"] as const;
export type InsightSeverity = (typeof INSIGHT_SEVERITIES)[number];

export const activityInsightSchema = z
  .object({
    title: z.string().min(1).max(80),
    observation: z.string().min(1).max(300),
    severity: z.enum(INSIGHT_SEVERITIES),
    suggestedAction: z.string().min(1).max(160).optional(),
  })
  .strict();
export const activityInsightsSchema = z.object({ insights: z.array(activityInsightSchema).min(1).max(3) }).strict();
export type ActivityInsight = z.infer<typeof activityInsightSchema>;
export type ActivityInsights = z.infer<typeof activityInsightsSchema>;

/** Mots refusés dans un constat (jargon, ou ce que l'analyse n'est pas). */
export const INSIGHTS_FORBIDDEN = ["bilan", "bilans", "DSP2", "BIC", "RLS", "EBE", "BFR", "SIG", "marge contributive", "compte de résultat", "ratio", "ratios", "OCR", "Factur-X", "API", "conseil fiscal", "optimisation fiscale"];

/** Points de base → « 64 % » (entier le plus proche, moitié vers le haut en valeur absolue). */
export function formatPercentBp(bp: number): string {
  return `${mulDivRound(bp, 1, 100)} %`;
}
const pctInt = (bp: number) => Math.abs(mulDivRound(bp, 1, 100));

const MONTHS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];
const monthLabel = (start: string) => `${MONTHS[Number(start.slice(5, 7)) - 1]} ${start.slice(0, 4)}`;
const ordinal = (i: number) => (i === 0 ? "1er" : `${i + 1}e`);
const dayLabel = (d: string) => (d.slice(8) === "01" ? "1er" : String(Number(d.slice(8))));

export interface InsightsProfile {
  isMicro: boolean;
  chargesVat: boolean;
  territory: Territory;
  legalFormCode: string | null;
  nafCode: string | null;
}
export interface PeriodTotalsLite {
  soldHtCents: number;
  cashedTtcCents: number;
}

/** Valeurs que l'assistant a le droit d'écrire. */
export interface AllowedNumbers {
  amountsCents: Set<number>;
  percents: Set<number>;
  days: Set<number>;
  /** Nombres sans unité permis en plus de 0 à 12 (nombre de devis, de factures). */
  counts: Set<number>;
  /** Montants avec leur signe (centimes), pour un « −180,00 € » écrit avec son signe. */
  signedAmountsCents: Set<number>;
  /** Pourcentages avec leur signe, pour un « +12 % » ou « -12 % » écrit avec son signe. */
  signedPercents: Set<number>;
  /** Années des mois envoyés. */
  years: Set<number>;
  /** Noms d'articles envoyés : leurs chiffres (« Radiateur 1500 W ») ne sont pas des nombres calculés. */
  labels: string[];
}
export interface InsightsInput {
  json: Record<string, unknown>;
  /** Texte canonique des chiffres envoyés : son empreinte dit si les chiffres ont changé. */
  sha256Input: string;
  allowed: AllowedNumbers;
}

/** Entrée de l'assistant pour un mois : chiffres du mois, mois d'avant, même mois l'an dernier, 12 mois (vendu, encaissé). */
export function insightsInput(i: { figures: ActivityFigures; previous: PeriodTotalsLite; lastYear: PeriodTotalsLite; profile: InsightsProfile }): InsightsInput {
  const f = i.figures;
  const allowed: AllowedNumbers = { amountsCents: new Set(), signedAmountsCents: new Set(), percents: new Set([50, 70]), days: new Set(), counts: new Set(), signedPercents: new Set([50, 70]), years: new Set(), labels: [] };
  const eur = (c: number) => {
    allowed.amountsCents.add(Math.abs(c));
    allowed.signedAmountsCents.add(c);
    return formatCents(c);
  };
  const pct = (bp: number | null) => {
    if (bp === null) return null;
    allowed.percents.add(pctInt(bp));
    allowed.signedPercents.add(mulDivRound(bp, 1, 100));
    return formatPercentBp(bp);
  };
  const change = (c: Change) => (c === null ? null : c.kind === "NOUVEAU" ? "nouveau (rien à la période d'avant)" : `${c.bp > 0 ? "+" : ""}${pct(c.bp)}`);
  const cmp: AnalyticsPeriod = f.sold.comparison;
  const json: Record<string, unknown> = {
    mois: monthLabel(f.period.start),
    moisEnCours: f.inProgress,
    entreprise: {
      microEntreprise: i.profile.isMicro,
      factureLaTva: i.profile.chargesVat,
      territoire: i.profile.territory,
      formeJuridique: i.profile.legalFormCode,
      codeActivite: i.profile.nafCode,
    },
    ventesHt: eur(f.sold.htCents),
    evolution: change(f.sold.change),
    comparaisonAvec: `du ${dayLabel(cmp.start)} au ${dayLabel(cmp.end)} ${monthLabel(cmp.start)}`,
    ventesSansFacture: eur(f.clients.withoutInvoiceHtCents),
    encaisse: eur(f.cashedTtcCents),
    moisPrecedent: { ventesHt: eur(i.previous.soldHtCents), encaisse: eur(i.previous.cashedTtcCents) },
    memeMoisAnDernier: { ventesHt: eur(i.lastYear.soldHtCents), encaisse: eur(i.lastYear.cashedTtcCents) },
    clients: f.clients.rows.slice(0, 5).map((c, k) => ({ client: `${ordinal(k)} client`, ventesHt: eur(c.htCents), part: f.sold.htCents > 0 ? pct(mulDivRound(c.htCents, 10_000, f.sold.htCents)) : null })),
    partDesTroisPremiers: pct(f.clients.top3ShareBp),
    dependanceAQuelquesClients: f.clients.concentrationAlert,
    articles: f.items.rows.slice(0, 8).map((r) => ({
      nom: r.label,
      type: r.nature === "BIEN" ? "bien" : "prestation",
      ventesHt: eur(r.salesCents),
      marge: r.marginCents === null ? null : eur(r.marginCents),
      tauxDeMarge: r.marginCents === null || r.coveredCents <= 0 ? null : pct(mulDivRound(r.marginCents, 10_000, r.coveredCents)),
      prixAchat: r.missing === "NON_RENSEIGNE" ? "non renseigné pour une partie" : r.missing === "UNITE_DIFFERENTE" ? "unité différente pour une partie" : r.estimated ? "estimé au prix actuel" : "connu",
    })),
    margeConnue: eur(f.items.marginCents),
    tauxDeMarge: pct(f.items.marginRateBp),
    partDesVentesAvecMarge: pct(f.items.coverageBp),
    devis: { signes: f.quotes.signed, acceptes: f.quotes.accepted, refuses: f.quotes.refused, enAttente: f.quotes.pending, tauxAcceptation: pct(f.quotes.rateBp) },
    delaiMoyenEncaissement: f.collection.avgDays === null ? null : `${f.collection.avgDays} jours`,
    facturesPayees: f.collection.count,
    douzeMois: f.months.map((m) => ({ mois: monthLabel(m.period.start), ventesHt: eur(m.soldHtCents), encaisse: eur(m.cashedTtcCents) })),
    ventesEnForteBaisse: f.dropAlert,
    frais: {
      parCategorie: f.expenses.byCategory.map((c) => ({
        categorie: categoryLabel(c.category),
        montant: eur(c.cents),
        evolutionSurTroisMois: c.changeBp === null ? null : `${c.changeBp > 0 ? "+" : ""}${pct(c.changeBp)}`,
        enHausse: c.rising,
      })),
      achatsEtSousTraitance: eur(f.expenses.directCents),
      tousLesFrais: eur(f.expenses.totalCents),
      apresAchatsEtSousTraitance: eur(f.expenses.afterDirectCents),
      apresTousVosFrais: eur(f.expenses.afterAllCents),
      resteAClasser: { nombre: f.expenses.toClassify.count, montant: eur(f.expenses.toClassify.cents) },
      tvaAPreciser: eur(f.expenses.vatUnknownCents),
    },
  };
  if (f.collection.avgDays !== null) allowed.days.add(f.collection.avgDays);
  for (const p of [f.period, cmp, ...f.months.map((m) => m.period)]) allowed.years.add(Number(p.start.slice(0, 4)));
  allowed.years.add(Number(f.period.start.slice(0, 4)) - 1);
  allowed.labels = f.items.rows.slice(0, 8).map((r) => normalize(r.label).toLowerCase());
  for (const n of [f.quotes.signed, f.quotes.accepted, f.quotes.refused, f.quotes.pending, f.collection.count, f.expenses.toClassify.count]) allowed.counts.add(n);
  return { json, sha256Input: JSON.stringify(json), allowed };
}

const normalize = (s: string) => s.replace(/[   ]/g, " ");
const NUM = String.raw`\d{1,3}(?: \d{3})+(?:,\d+)?|\d+(?:,\d+)?`;
const AMOUNT = new RegExp(String.raw`([+\-−])?(${NUM}) ?(?:€|euros?\b)`, "giu");
const PERCENT = new RegExp(String.raw`([+\-−])?(${NUM}) ?%`, "gu");
const DAYS = new RegExp(String.raw`(${NUM}) ?jours?\b`, "giu");
const DATE = new RegExp(String.raw`\b(\d{1,2})(?:er)? (?:${MONTHS.join("|")}|janv|févr|avr|juil|sept|oct|nov|déc)(?![\p{L}])`, "giu");
/** Petit nombre suivi d'une échelle ou d'un multiple : un calcul déguisé (« 5 k€ », « 12 mille euros », « 3 fois »). */
const SCALE = new RegExp(String.raw`\d+(?:,\d+)? ?(?:k(?![\p{L}])|k€|mille|millions?|milliards?|pour ?cents?|fois|points?)(?![\p{L}])`, "iu");
const ORDINAL = /\b\d{1,2}(?:er|re|e|ème)\b/gu;
const YEAR = /\b(?:19|20)\d{2}\b/gu;
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function toCents(s: string): number | null {
  const [ent, dec = ""] = s.replace(/ /g, "").split(",");
  if (dec.length > 2) return null;
  return Number(ent) * 100 + Number(dec.padEnd(2, "0"));
}
const toNumber = (s: string) => Number(s.replace(/ /g, "").replace(",", "."));

/** Garde « zéro calcul » : chaque montant, pourcentage ou nombre de jours écrit figure dans les chiffres envoyés. */
export function checkInsightNumbers(r: ActivityInsights, input: Pick<InsightsInput, "allowed">): "OK" | "NOMBRE_INCONNU" | "MOT_INTERDIT" {
  const { allowed } = input;
  for (const c of r.insights) {
    let t = normalize([c.title, c.observation, c.suggestedAction ?? ""].join(" \n "));
    // Les noms d'articles envoyés sont recopiés tels quels : leurs chiffres ne comptent pas.
    for (const l of allowed.labels) if (/\d/.test(l)) t = t.replace(new RegExp(escape(l), "giu"), " ");
    if (SCALE.test(t)) return "NOMBRE_INCONNU";
    for (const w of INSIGHTS_FORBIDDEN) if (new RegExp(String.raw`(^|[^\p{L}])${w}([^\p{L}]|$)`, "iu").test(t)) return "MOT_INTERDIT";
    let bad = false;
    t = t.replace(AMOUNT, (_m, sign: string | undefined, n: string) => {
      const cents = toCents(n);
      // Un montant écrit avec son signe doit avoir ce signe dans les chiffres envoyés (« −180,00 € » : un reste négatif).
      if (cents === null || !allowed.amountsCents.has(cents) || (sign && !allowed.signedAmountsCents.has(sign === "+" ? cents : -cents))) bad = true;
      return " ";
    });
    t = t.replace(PERCENT, (_m, sign: string | undefined, n: string) => {
      const v = toNumber(n);
      if (!allowed.percents.has(v) || (sign && !allowed.signedPercents.has(sign === "+" ? v : -v))) bad = true;
      return " ";
    });
    t = t.replace(DAYS, (_m, n: string) => {
      if (!allowed.days.has(toNumber(n))) bad = true;
      return " ";
    });
    if (bad) return "NOMBRE_INCONNU";
    t = t.replace(DATE, (m, d: string) => (Number(d) >= 1 && Number(d) <= 31 ? " " : m)).replace(ORDINAL, " ").replace(YEAR, (y) => (allowed.years.has(Number(y)) ? " " : y));
    for (const m of t.matchAll(/\d+(?:[ ,]\d+)*/gu)) {
      const n = toNumber(m[0]);
      if (!(Number.isInteger(n) && n >= 0 && n <= 12) && !allowed.counts.has(n)) return "NOMBRE_INCONNU";
    }
  }
  return "OK";
}
