import { isoDateSchema, type Period, type Territory } from "./schemas.js";

const DOM_REDUCED: readonly Territory[] = ["REUNION", "GUADELOUPE", "MARTINIQUE", "GUYANE"];

const pad = (n: number) => String(n).padStart(2, "0");

/**
 * Période de cotisations du micro-entrepreneur selon son ancienneté (règle URSSAF outre-mer, hors Mayotte) :
 * P1 jusqu'à la fin du 7e trimestre civil qui suit celui du début d'activité,
 * P2 jusqu'à la fin de la 3e année civile (l'année de début compte pour la 1re), P3 ensuite.
 * En métropole (et à Mayotte, qui a son propre régime) : `ALL`.
 */
export function urssafPeriod(territory: Territory, activityStart: string, date: string): Period {
  const start = isoDateSchema.parse(activityStart);
  const day = isoDateSchema.parse(date);
  if (day < start) throw new RangeError("La date demandée précède le début d'activité.");
  if (!DOM_REDUCED.includes(territory)) return "ALL";

  const year = Number(start.slice(0, 4));
  const startQuarter = year * 4 + Math.floor((Number(start.slice(5, 7)) - 1) / 3);
  const lastP1Quarter = startQuarter + 7;
  const p1Year = Math.floor(lastP1Quarter / 4);
  const p1EndMonth = (lastP1Quarter % 4) * 3 + 3;
  const p1End = `${p1Year}-${pad(p1EndMonth)}-${p1EndMonth === 3 || p1EndMonth === 12 ? 31 : 30}`;
  const p2End = `${year + 2}-12-31`;

  if (day <= p1End) return "DOM_P1";
  if (day <= p2End) return "DOM_P2";
  return "DOM_P3";
}
