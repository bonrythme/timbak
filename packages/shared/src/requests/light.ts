import { addDays } from "../dates/local-date.js";
import type { PlanningRules } from "../planning/rules.js";
import type { Slot } from "../planning/slots.js";
import type { StockUnit } from "../stock/units.js";

/*
 * Feu tricolore d'une demande (T4.1 étape 2, ADR-045, conception § 7.5) : calculé ici, jamais par l'assistant
 * (CLAUDE.md § 3 règle 4). Prête (vert) : tout est relié, en stock, avec un créneau dans la période souhaitée.
 * Avec délai (orange) : article à commander, pas de place dans la période, ou jours et horaires inconnus.
 * À préciser (rouge du feu, montré en ambre) : demande floue, ligne non reliée, quantité absente.
 */
export interface ResolvedLine {
  itemId: string | null;
  label: string;
  /** Quantité en millièmes, `null` si absente ou illisible. */
  qtyMilli: number | null;
  unit: StockUnit;
  kind: "ARTICLE" | "PRESTATION";
  /** Stock vendable en millièmes (article seulement). */
  sellableMilli: number | null;
  restockDays: number | null;
  durationMinutes: number | null;
}

export interface LightInput {
  lines: readonly ResolvedLine[];
  /** Faux quand l'assistant juge la demande floue ou sur-mesure. */
  clear: boolean;
  /** Jours et horaires de travail renseignés dans la Mémoire. */
  workTimeKnown: boolean;
  today: string;
  /** Dernier jour de la période souhaitée. */
  windowTo: string;
  slotInWindow: Slot | null;
  /** Premier créneau libre à partir de ce jour (borné par l'appelant). */
  slotFrom: (date: string) => Slot | null;
}

export type LightResult =
  | { light: "VERT"; slot: Slot }
  | { light: "ORANGE"; reason: "STOCK" | "PLANNING" | "HORAIRES"; missing: string[]; restockKnown: boolean; slot: Slot | null }
  | { light: "ROUGE"; reason: "PAS_CLAIR" | "VIDE" | "NON_RELIE" | "QUANTITE" };

export function requestLight(i: LightInput): LightResult {
  if (!i.clear) return { light: "ROUGE", reason: "PAS_CLAIR" };
  if (i.lines.length === 0) return { light: "ROUGE", reason: "VIDE" };
  if (i.lines.some((l) => l.itemId === null)) return { light: "ROUGE", reason: "NON_RELIE" };
  if (i.lines.some((l) => l.qtyMilli === null || l.qtyMilli <= 0)) return { light: "ROUGE", reason: "QUANTITE" };
  // Le même article sur plusieurs lignes : quantités additionnées avant de comparer au stock, nommé une fois.
  const wanted = new Map<string, number>();
  for (const l of i.lines) if (l.itemId) wanted.set(l.itemId, (wanted.get(l.itemId) ?? 0) + (l.qtyMilli ?? 0));
  const seen = new Set<string>();
  const short = i.lines.filter((l) => {
    if (l.kind !== "ARTICLE" || l.sellableMilli === null || !l.itemId || seen.has(l.itemId)) return false;
    seen.add(l.itemId);
    return l.sellableMilli < (wanted.get(l.itemId) ?? 0);
  });
  const missing = short.map((l) => l.label);
  const restockKnown = short.every((l) => l.restockDays !== null);
  if (!i.workTimeKnown) return { light: "ORANGE", reason: "HORAIRES", missing, restockKnown, slot: null };
  if (short.length > 0) {
    if (!restockKnown) return { light: "ORANGE", reason: "STOCK", missing, restockKnown, slot: null };
    const delay = Math.max(...short.map((l) => l.restockDays ?? 0));
    return { light: "ORANGE", reason: "STOCK", missing, restockKnown, slot: i.slotFrom(addDays(i.today, delay)) };
  }
  if (i.slotInWindow) return { light: "VERT", slot: i.slotInWindow };
  return { light: "ORANGE", reason: "PLANNING", missing, restockKnown, slot: i.slotFrom(addDays(i.windowTo, 1)) };
}

const QUARTER = 15;
const MAX_MINUTES = 1440;

/**
 * Durée à chercher dans le planning : heures (quantité × 60 min), jours (journées entières), sinon durée habituelle
 * de l'article × quantité, sinon la durée par défaut du planning. Minutes arrondies au quart d'heure supérieur.
 */
export function searchDuration(lines: readonly ResolvedLine[], rules: PlanningRules): { minutes: number } | { days: number } {
  let minutes = 0;
  let days = 0;
  for (const l of lines) {
    if (l.qtyMilli === null || l.qtyMilli <= 0) continue;
    if (l.unit === "HEURE") minutes += (l.qtyMilli * 60) / 1000;
    else if (l.unit === "JOUR") days += Math.ceil(l.qtyMilli / 1000);
    else if (l.durationMinutes !== null) minutes += (l.durationMinutes * l.qtyMilli) / 1000;
  }
  if (days > 0) return { days: Math.min(days, 60) };
  if (minutes <= 0) return { minutes: rules.defaultDurationMinutes };
  return { minutes: Math.min(MAX_MINUTES, Math.max(QUARTER, Math.ceil(minutes / QUARTER) * QUARTER)) };
}
