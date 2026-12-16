import type { Territory } from "../tax-rates/schemas.js";

/**
 * Fuseau de chaque territoire (choix de Nicolas, 14/12 — ADR-028) : la date d'émission d'une facture, l'année de
 * son numéro, son échéance et la date d'un devis suivent l'heure locale de l'entreprise, pas celle de Paris.
 */
export const TERRITORY_TIMEZONE: Readonly<Record<Territory, string>> = Object.freeze({
  FR_METRO: "Europe/Paris",
  REUNION: "Indian/Reunion",
  GUADELOUPE: "America/Guadeloupe",
  MARTINIQUE: "America/Martinique",
  GUYANE: "America/Cayenne",
  MAYOTTE: "Indian/Mayotte",
});

/** Fuseau par défaut tant que le territoire n'est pas confirmé (T4.3 1c, ADR-049). */
export const DEFAULT_TIME_ZONE = "Europe/Paris";

/** Fuseau des heures affichées à l'écran : celui du territoire confirmé, Paris sinon (T4.3 1c, ADR-049). */
export function timeZoneOf(territory: Territory | null | undefined): string {
  return territory ? TERRITORY_TIMEZONE[territory] : DEFAULT_TIME_ZONE;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

/** Date du calendrier (`AAAA-MM-JJ`) à l'heure locale du territoire, pour un instant donné. */
export function localDate(at: Date, territory: Territory): string {
  const tz = TERRITORY_TIMEZONE[territory];
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
    formatters.set(tz, f);
  }
  return f.format(at);
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** Date du calendrier + N jours. */
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  if (!ISO.test(date) || Number.isNaN(d.getTime()) || !Number.isInteger(days)) throw new RangeError(`date invalide : ${date}`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
