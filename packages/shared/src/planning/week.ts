import { addDays, localDate } from "../dates/local-date.js";
import type { Territory } from "../tax-rates/schemas.js";
import type { PlanningRules, WeekDay } from "./rules.js";
import { freeSlots, missionBusy, type Busy, type Slot } from "./slots.js";
import { dayBounds } from "./time.js";

/*
 * Semaine du planning (T4.1, ADR-044) : missions par jour, heures occupées de l'agenda rognées au jour, créneaux libres
 * de la durée par défaut, prochain créneau libre sur 60 jours. Tout est calculé ici, jamais par l'assistant.
 */
export interface WeekMission {
  id: string;
  title: string;
  clientName: string | null;
  status: string;
  scheduledOn: string;
  startsAt: Date | null;
  durationMinutes: number | null;
  endsOn: string | null;
}
export interface WeekInput {
  /** Premier jour affiché (`AAAA-MM-JJ`). */
  start: string;
  now: Date;
  territory: Territory;
  rules: PlanningRules;
  workDays: readonly WeekDay[];
  workHours: { start: string; end: string } | null;
  missions: readonly WeekMission[];
  agendaBusy: readonly { start: Date; end: Date }[];
}
type Range = { start: string; end: string };
export interface WeekDayView {
  date: string;
  missions: { id: string; title: string; clientName: string | null; start: string; end: string; allDay: boolean; done: boolean }[];
  busy: Range[];
  free: Range[];
}
export interface WeekView {
  days: WeekDayView[];
  nextFree: Range | null;
  needsHours: boolean;
}

export const WEEK_DAYS_SHOWN = 7;
export const NEXT_FREE_DAYS = 60;
const MIN = 60_000;
const iso = (s: Slot): Range => ({ start: s.start.toISOString(), end: s.end.toISOString() });
const OPEN = new Set(["A_FAIRE", "COMMENCEE"]);

export function buildWeek(input: WeekInput): WeekView {
  const { territory, rules } = input;
  const busy: Busy[] = [
    ...input.missions.flatMap((m) => missionBusy(m, rules, territory)),
    ...input.agendaBusy.map((b) => ({ start: b.start, end: b.end, kind: "AGENDA" as const })),
  ];
  const base = { workDays: input.workDays, workHours: input.workHours, rules, busy, now: input.now, territory, durationMinutes: rules.defaultDurationMinutes };
  const first = dayBounds(input.start, territory).start;
  const last = dayBounds(addDays(input.start, WEEK_DAYS_SHOWN - 1), territory).end;
  const free = freeSlots({ ...base, from: first, to: last, maxPerDay: 3, max: WEEK_DAYS_SHOWN * 3 });
  const [next] = freeSlots({ ...base, from: input.now, to: dayBounds(addDays(localDate(input.now, territory), NEXT_FREE_DAYS), territory).end, max: 1 });

  const days: WeekDayView[] = [];
  for (let i = 0; i < WEEK_DAYS_SHOWN; i++) {
    const date = addDays(input.start, i);
    const { start, end } = dayBounds(date, territory);
    const missions = input.missions.flatMap((m) => {
      const done = !OPEN.has(m.status);
      const base = { id: m.id, title: m.title, clientName: m.clientName, done };
      if (m.startsAt) {
        if (localDate(m.startsAt, territory) !== date) return [];
        const e = new Date(m.startsAt.getTime() + (m.durationMinutes ?? rules.defaultDurationMinutes) * MIN);
        return [{ ...base, start: m.startsAt.toISOString(), end: e.toISOString(), allDay: false }];
      }
      if (m.scheduledOn > date || (m.endsOn ?? m.scheduledOn) < date) return [];
      return [{ ...base, start: start.toISOString(), end: end.toISOString(), allDay: true }];
    });
    const dayBusy = input.agendaBusy
      .filter((b) => b.start < end && b.end > start)
      .map((b) => ({ start: new Date(Math.max(b.start.getTime(), start.getTime())), end: new Date(Math.min(b.end.getTime(), end.getTime())) }))
      .sort((a, b) => a.start.getTime() - b.start.getTime())
      .map(iso);
    const dayFree = free.filter((s) => localDate(s.start, territory) === date).map(iso);
    days.push({ date, missions, busy: dayBusy, free: dayFree });
  }
  return { days, nextFree: next ? iso(next) : null, needsHours: input.workDays.length === 0 || input.workHours === null };
}

export const STALE_AFTER_MS = 2 * 3_600_000;

/** Agenda non lu depuis 2 h (dernière lecture réussie, ou ajout s'il n'a jamais été lu) : le plus ancien. */
export function staleAgenda(sources: readonly { label: string; createdAt: Date; lastOkAt: Date | null }[], now: Date): { label: string; since: string } | null {
  let worst: { label: string; since: Date } | null = null;
  for (const s of sources) {
    const since = s.lastOkAt ?? s.createdAt;
    if (now.getTime() - since.getTime() < STALE_AFTER_MS) continue;
    if (!worst || since < worst.since) worst = { label: s.label, since };
  }
  return worst ? { label: worst.label, since: worst.since.toISOString() } : null;
}
