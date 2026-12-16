import ICAL from "ical.js";
import { TERRITORY_TIMEZONE, isIanaZone, wallTimeToUtc, zonedToUtc, type Territory } from "@timbak/shared";

/*
 * Heures occupées d'un agenda (T4.1, ADR-044). Seul module qui lit un fichier d'agenda, par `ical.js` 2.2.1 (accord
 * de Nicolas du 15/12) : répétitions (RRULE, RDATE, EXDATE, RECURRENCE-ID) et fuseaux déclarés dans le fichier
 * (VTIMEZONE, dont les noms Windows d'Outlook). La sortie ne contient QUE début, fin et « toute la journée » : ni titre,
 * ni description, ni lieu, ni invités (le type le garantit). Rien n'est journalisé.
 */
export interface BusySpan {
  start: Date;
  end: Date;
  allDay: boolean;
}
export type ParseBusyResult = { ok: true; busy: BusySpan[]; truncated: boolean } | { ok: false; error: "ILLISIBLE" };

/** Occupations gardées au plus par agenda. */
export const MAX_BUSY_PER_SOURCE = 5_000;
/** Pas de répétition parcourus au plus pour un événement, et pour tout le fichier (ajustement 3 de Nicolas). */
export const MAX_STEPS_PER_EVENT = 20_000;
export const MAX_STEPS_PER_FILE = 100_000;
/** Temps de calcul au plus pour un fichier. */
export const MAX_PARSE_MS = 3_000;

type Ev = InstanceType<typeof ICAL.Event>;
type T = InstanceType<typeof ICAL.Time>;

export function parseBusy(ics: string, window: { from: Date; to: Date }, territory: Territory, clock: () => number = Date.now): ParseBusyResult {
  let root: InstanceType<typeof ICAL.Component>;
  try {
    root = new ICAL.Component(ICAL.parse(ics) as unknown[]);
  } catch {
    return { ok: false, error: "ILLISIBLE" };
  }
  if (root.name !== "vcalendar") return { ok: false, error: "ILLISIBLE" };
  // Relecture Fable : le travail interne d'ical.js échappe aux plafonds. Avant toute lecture, on écarte ce que Google
  // et Outlook n'écrivent jamais : répétitions à la seconde, à la minute ou à l'heure (seul le premier rendez-vous
  // compte) et fuseaux déclarés avec une règle autre qu'annuelle (l'heure est alors lue au fuseau du territoire).
  let truncated = disarm(root);
  const territoryZone = TERRITORY_TIMEZONE[territory];
  const from = window.from.getTime();
  const to = window.to.getTime();
  const started = clock();
  const out: BusySpan[] = [];
  let steps = 0;

  // Événements regroupés par UID : l'événement principal et ses occurrences modifiées (RECURRENCE-ID).
  const masters = new Map<string, Ev>();
  const exceptions: Ev[] = [];
  for (const c of root.getAllSubcomponents("vevent")) {
    let ev: Ev;
    try {
      ev = new ICAL.Event(c);
    } catch {
      truncated = true;
      continue;
    }
    const uid = String(c.getFirstPropertyValue("uid") ?? "");
    // Missions de Timbak ré-importées par l'agenda (flux publié) : jamais comptées deux fois.
    if (uid.startsWith("timbak-")) continue;
    if (ev.isRecurrenceException()) exceptions.push(ev);
    else if (!masters.has(uid)) masters.set(uid, ev);
  }
  for (const [i, ex] of exceptions.entries()) {
    const m = masters.get(String(ex.uid));
    if (m) {
      try {
        m.relateException(ex);
      } catch {
        truncated = true;
      }
    } else masters.set(`${String(ex.uid)}#seule#${i}`, ex);
  }

  const ignored = (c: InstanceType<typeof ICAL.Component>) => {
    const transp = String(c.getFirstPropertyValue("transp") ?? "").toUpperCase();
    const status = String(c.getFirstPropertyValue("status") ?? "").toUpperCase();
    return transp === "TRANSPARENT" || status === "CANCELLED";
  };

  /** Instant d'une heure lue : fuseau du fichier, sinon fuseau IANA nommé, sinon fuseau du territoire (heure flottante). */
  const instant = (t: T, tzid: string | null): number => {
    if (t.isDate) return zonedToUtc(dateOf(t), 0, territory).getTime();
    const zone = t.zone as { tzid?: string } | null;
    if (zone && zone.tzid && zone.tzid !== "floating") return t.toUnixTime() * 1000;
    const tz = tzid && isIanaZone(tzid) ? tzid : territoryZone;
    return wallTimeToUtc(Date.UTC(t.year, t.month - 1, t.day, t.hour, t.minute, t.second), tz).getTime();
  };

  const push = (c: InstanceType<typeof ICAL.Component>, s: T, e: T | null) => {
    if (ignored(c)) return;
    const tzid = (c.getFirstProperty("dtstart")?.getParameter("tzid") as string | undefined) ?? null;
    const allDay = s.isDate;
    const a = instant(s, tzid);
    let b: number;
    if (allDay) {
      // Fin exclusive (date du lendemain) ; sans fin : une journée.
      const endDate = e && e.isDate ? dateOf(e) : nextDay(dateOf(s));
      b = zonedToUtc(endDate <= dateOf(s) ? nextDay(dateOf(s)) : endDate, 0, territory).getTime();
    } else b = e ? instant(e, (c.getFirstProperty("dtend")?.getParameter("tzid") as string | undefined) ?? tzid) : a;
    if (!(b > a) || b <= from || a >= to) return;
    if (out.length >= MAX_BUSY_PER_SOURCE) {
      truncated = true;
      return;
    }
    out.push({ start: new Date(a), end: new Date(b), allDay });
  };

  // Rendez-vous simples d'abord (coût nul) : un plafond atteint par une répétition ne les fait jamais perdre.
  const ordered = [...masters.values()].sort((a, b) => Number(a.isRecurring()) - Number(b.isRecurring()));
  for (const ev of ordered) {
    if (steps >= MAX_STEPS_PER_FILE || clock() - started > MAX_PARSE_MS) {
      truncated = true;
      break;
    }
    try {
      if (!ev.isRecurring()) {
        push(ev.component, ev.startDate, ev.endDate ?? null);
        continue;
      }
      const it = ev.iterator();
      for (let n = 0; ; n++) {
        if (n >= MAX_STEPS_PER_EVENT || ++steps > MAX_STEPS_PER_FILE || (n % 256 === 0 && clock() - started > MAX_PARSE_MS)) {
          truncated = true;
          break;
        }
        const next = it.next();
        if (!next) break;
        const d = ev.getOccurrenceDetails(next);
        const startMs = d.startDate.isDate ? zonedToUtc(dateOf(d.startDate), 0, territory).getTime() : d.startDate.toUnixTime() * 1000;
        // Fenêtre dépassée : plus rien à lire pour cet événement (les occurrences vont croissant).
        if (startMs >= to + 86_400_000 && !d.item.isRecurrenceException()) break;
        push(d.item.component, d.startDate, d.endDate);
        if (out.length >= MAX_BUSY_PER_SOURCE && truncated) break;
      }
    } catch {
      truncated = true;
    }
  }
  out.sort((x, y) => x.start.getTime() - y.start.getTime());
  return { ok: true, busy: out, truncated };
}

const FAST = new Set(["SECONDLY", "MINUTELY", "HOURLY"]);
const freqOf = (p: InstanceType<typeof ICAL.Property>) => String((p.getFirstValue() as { freq?: string } | null)?.freq ?? "").toUpperCase();

/** Retire les règles trop coûteuses et les fuseaux piégés ; vrai si quelque chose a été écarté. */
function disarm(root: InstanceType<typeof ICAL.Component>): boolean {
  let dropped = false;
  for (const c of root.getAllSubcomponents("vevent")) {
    for (const p of c.getAllProperties("rrule")) {
      if (FAST.has(freqOf(p))) {
        c.removeProperty(p);
        dropped = true;
      }
    }
  }
  for (const z of root.getAllSubcomponents("vtimezone")) {
    const rules = z.getAllSubcomponents().flatMap((part) => part.getAllProperties("rrule"));
    if (rules.some((p) => freqOf(p) !== "YEARLY")) {
      root.removeSubcomponent(z);
      dropped = true;
    }
  }
  return dropped;
}

const dateOf = (t: T) => `${String(t.year).padStart(4, "0")}-${String(t.month).padStart(2, "0")}-${String(t.day).padStart(2, "0")}`;
const nextDay = (d: string) => {
  const x = new Date(`${d}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() + 1);
  return x.toISOString().slice(0, 10);
};
