import { TERRITORY_TIMEZONE, addDays } from "../dates/local-date.js";
import type { Territory } from "../tax-rates/schemas.js";
import type { WeekDay } from "./rules.js";

/*
 * Heure locale d'un territoire (T4.1) : sans dépendance, par `Intl`. La Réunion n'a pas d'heure d'été ; la métropole
 * en a une (jours de changement testés).
 */
const partsFormatters = new Map<string, Intl.DateTimeFormat>();

function parts(at: Date, tz: string): Record<string, number> {
  let f = partsFormatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    partsFormatters.set(tz, f);
  }
  const out: Record<string, number> = {};
  for (const p of f.formatToParts(at)) if (p.type !== "literal") out[p.type] = Number(p.value);
  return out;
}

/** Décalage du fuseau à cet instant, en minutes (Paris l'hiver : +60). */
export function offsetMinutes(at: Date, territory: Territory): number {
  return offsetMinutesIn(at, TERRITORY_TIMEZONE[territory]);
}

/** Même chose pour un fuseau IANA quelconque (agenda lu, T4.1). */
export function offsetMinutesIn(at: Date, tz: string): number {
  const p = parts(at, tz);
  const asUtc = Date.UTC(p["year"]!, p["month"]! - 1, p["day"]!, p["hour"]!, p["minute"]!, p["second"]!);
  return Math.round((asUtc - Math.floor(at.getTime() / 1000) * 1000) / 60_000);
}

/**
 * Instant d'une date locale + minutes depuis minuit, au fuseau du territoire. Une heure qui n'existe pas (saut du
 * printemps) est décalée d'autant ; une heure qui existe deux fois (automne) prend la première.
 */
export function zonedToUtc(date: string, minutes: number, territory: Territory): Date {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return wallTimeToUtc(Date.UTC(y, m - 1, d, 0, minutes), TERRITORY_TIMEZONE[territory]);
}

/**
 * Heure murale (exprimée comme si c'était de l'UTC, en millisecondes) → instant, dans un fuseau IANA. Saut du
 * printemps : décalée d'autant ; heure en double de l'automne : la première.
 */
export function wallTimeToUtc(naive: number, tz: string): Date {
  const before = offsetMinutesIn(new Date(naive - 86_400_000), tz);
  const after = offsetMinutesIn(new Date(naive + 86_400_000), tz);
  const valid = [...new Set([before, after])]
    .map((o) => naive - o * 60_000)
    .filter((t) => naive - offsetMinutesIn(new Date(t), tz) * 60_000 === t)
    .sort((a, b) => a - b);
  return new Date(valid[0] ?? naive - before * 60_000);
}

/** Fuseau IANA reconnu par le moteur (« Europe/Paris ») ? Les noms Windows (« Romance Standard Time ») ne le sont pas. */
export function isIanaZone(tz: string): boolean {
  if (!/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+){0,2}$/.test(tz)) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Minuit local de cette date (début de la journée), et minuit du lendemain. */
export function dayBounds(date: string, territory: Territory): { start: Date; end: Date } {
  return { start: zonedToUtc(date, 0, territory), end: zonedToUtc(addDays(date, 1), 0, territory) };
}

const DAY_CODES: WeekDay[] = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];

/** Jour de la semaine d'une date du calendrier. */
export function weekDayOf(date: string): WeekDay {
  return DAY_CODES[new Date(`${date}T12:00:00Z`).getUTCDay()]!;
}

/** Minutes depuis minuit local pour cet instant. */
export function localMinutes(at: Date, territory: Territory): number {
  const p = parts(at, TERRITORY_TIMEZONE[territory]);
  return p["hour"]! * 60 + p["minute"]!;
}
