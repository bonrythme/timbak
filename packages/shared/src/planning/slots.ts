import { addDays, localDate } from "../dates/local-date.js";
import type { Territory } from "../tax-rates/schemas.js";
import { minutesOf, type PlanningRules, type WeekDay } from "./rules.js";
import { dayBounds, weekDayOf, zonedToUtc } from "./time.js";

/*
 * Créneaux libres (T4.1, ADR-044) : calculés à la demande, jamais par l'assistant (CLAUDE.md § 3 règle 4).
 * Occupé = missions ouvertes (avec heure, ou toute la journée) + heures occupées de l'agenda, chacune élargie de la
 * marge. Un instant est pris si au moins N interventions s'y recouvrent ; l'agenda du dirigeant compte pour 1.
 */
export type Busy = { start: Date; end: Date; kind: "MISSION" | "AGENDA" };
export type Slot = { start: Date; end: Date };

const MIN = 60_000;
const QUARTER = 15 * MIN;
/** Jours parcourus au plus (fenêtre de recherche). */
const MAX_DAYS = 400;

export interface MissionTiming {
  startsAt: Date | null;
  durationMinutes: number | null;
  scheduledOn: string | null;
  endsOn: string | null;
  status: string;
}

/** Occupation d'une mission : ouverte seulement ; avec heure (durée, sinon durée par défaut) ou journées entières. */
export function missionBusy(m: MissionTiming, rules: PlanningRules, territory: Territory): Busy[] {
  if (m.status !== "A_FAIRE" && m.status !== "COMMENCEE") return [];
  if (m.startsAt) return [{ start: m.startsAt, end: new Date(m.startsAt.getTime() + (m.durationMinutes ?? rules.defaultDurationMinutes) * MIN), kind: "MISSION" }];
  if (!m.scheduledOn) return [];
  return [{ start: dayBounds(m.scheduledOn, territory).start, end: dayBounds(m.endsOn ?? m.scheduledOn, territory).end, kind: "MISSION" }];
}

const ceilQuarter = (t: number) => Math.ceil(t / QUARTER) * QUARTER;

/**
 * Premier instant proposable : N = 0 → maintenant + marge, au quart d'heure suivant ; N ≥ 1 → ouverture du N-ième
 * jour travaillé après aujourd'hui (heure locale). `null` si les jours ou les heures manquent.
 */
export function firstNoticeInstant(
  now: Date,
  noticeDays: number,
  workDays: readonly WeekDay[],
  workHours: { start: string; end: string } | null,
  bufferMinutes: number,
  territory: Territory,
): Date | null {
  if (workDays.length === 0 || !workHours) return null;
  if (noticeDays === 0) return new Date(ceilQuarter(now.getTime() + bufferMinutes * MIN));
  let date = localDate(now, territory);
  for (let i = 0, found = 0; i < 7 * 15; i++) {
    date = addDays(date, 1);
    if (workDays.includes(weekDayOf(date)) && ++found === noticeDays) return zonedToUtc(date, minutesOf(workHours.start), territory);
  }
  return null;
}

type Interval = [number, number];

/** Union d'intervalles (triés, fusionnés). */
function union(list: Interval[]): Interval[] {
  const sorted = [...list].sort((a, b) => a[0] - b[0]);
  const out: Interval[] = [];
  for (const [a, b] of sorted) {
    const last = out.at(-1);
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

/** Nombre d'interventions en même temps au plus fort, sur [a, b). */
function peak(intervals: Interval[], a: number, b: number): number {
  const events: [number, number][] = [];
  for (const [s, e] of intervals) {
    if (e <= a || s >= b) continue;
    events.push([Math.max(s, a), 1], [Math.min(e, b), -1]);
  }
  events.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  let cur = 0;
  let max = 0;
  for (const [, d] of events) {
    cur += d;
    if (cur > max) max = cur;
  }
  return max;
}

export interface FreeSlotsInput {
  workDays: readonly WeekDay[];
  workHours: { start: string; end: string } | null;
  rules: PlanningRules;
  busy: readonly Busy[];
  from: Date;
  to: Date;
  durationMinutes: number;
  now: Date;
  territory: Territory;
  /** 3 par défaut. */
  maxPerDay?: number;
  /** 10 par défaut. */
  max?: number;
}

export function freeSlots(input: FreeSlotsInput): Slot[] {
  const { workDays, workHours, rules, territory } = input;
  const maxPerDay = input.maxPerDay ?? 3;
  const max = input.max ?? 10;
  const earliest = firstNoticeInstant(input.now, rules.noticeDays, workDays, workHours, rules.bufferMinutes, territory);
  if (!earliest || !workHours || max <= 0) return [];
  const startMin = Math.max(input.from.getTime(), earliest.getTime());
  const endMax = input.to.getTime();
  if (startMin >= endMax) return [];

  const buf = rules.bufferMinutes * MIN;
  const real = (b: Busy): Interval => [b.start.getTime(), b.end.getTime()];
  // Missions une à une ; l'agenda du dirigeant fusionné (compte pour 1, quel que soit le nombre de rendez-vous).
  const occupied: Interval[] = [...input.busy.filter((b) => b.kind === "MISSION").map(real), ...union(input.busy.filter((b) => b.kind === "AGENDA").map(real))];
  // Marge appliquée au créneau proposé (relecture Fable) : deux missions qui se suivent ne comptent pas pour 2.
  const taken = (a: number, b: number) => peak(occupied, a - buf, b + buf) >= rules.parallelJobs;

  const dur = input.durationMinutes * MIN;
  const open = minutesOf(workHours.start);
  const close = minutesOf(workHours.end);
  const pause = rules.breakStart && rules.breakEnd ? [minutesOf(rules.breakStart), minutesOf(rules.breakEnd)] : null;
  const dayLength = (close - open - (pause ? Math.max(0, Math.min(close, pause[1]!) - Math.max(open, pause[0]!)) : 0)) * MIN;

  // Jours travaillés de la fenêtre, avec leurs plages (pause exclue).
  const days: { date: string; open: number; close: number; segments: Interval[] }[] = [];
  let date = localDate(new Date(startMin), territory);
  for (let i = 0; i < MAX_DAYS; i++, date = addDays(date, 1)) {
    const o = zonedToUtc(date, open, territory).getTime();
    if (o >= endMax) break;
    if (!workDays.includes(weekDayOf(date))) continue;
    const c = zonedToUtc(date, close, territory).getTime();
    const segments: Interval[] = [];
    if (pause && pause[0]! < close && pause[1]! > open) {
      const ps = zonedToUtc(date, Math.max(open, pause[0]!), territory).getTime();
      const pe = zonedToUtc(date, Math.min(close, pause[1]!), territory).getTime();
      if (ps > o) segments.push([o, ps]);
      if (c > pe) segments.push([pe, c]);
    } else segments.push([o, c]);
    days.push({ date, open: o, close: c, segments });
  }

  const out: Slot[] = [];
  // Plus long que la plus longue plage d'une journée (pause réglée) mais tient dans la journée : journée entière libre.
  const longest = Math.max(0, ...days.flatMap((d) => d.segments.map(([a, b]) => b - a)));
  if (dur <= dayLength && dur > longest) {
    for (const d of days) {
      if (out.length >= max) break;
      if (d.open < startMin || d.close > endMax) continue;
      if (!taken(d.open, d.close)) out.push({ start: new Date(d.open), end: new Date(d.close) });
    }
    return out;
  }
  if (dur > dayLength) {
    // Plus long qu'une journée : premiers jours travaillés consécutifs entièrement libres, un départ par jour.
    const need = Math.ceil(dur / dayLength);
    for (let i = 0; i + need <= days.length && out.length < max; i++) {
      const run = days.slice(i, i + need);
      if (run[0]!.open < startMin || run.at(-1)!.close > endMax) continue;
      if (run.every((d) => !taken(d.open, d.close))) out.push({ start: new Date(run[0]!.open), end: new Date(run.at(-1)!.close) });
    }
    return out;
  }

  for (const day of days) {
    let perDay = 0;
    for (const [s, e] of day.segments) {
      let t = ceilQuarter(Math.max(s, startMin));
      while (t + dur <= e && t + dur <= endMax && perDay < maxPerDay && out.length < max) {
        if (taken(t, t + dur)) {
          t += QUARTER;
          continue;
        }
        out.push({ start: new Date(t), end: new Date(t + dur) });
        perDay++;
        t += dur;
      }
    }
    if (out.length >= max) break;
  }
  return out;
}

export interface SlotStillFreeInput {
  start: Date;
  end: Date;
  workDays: readonly WeekDay[];
  workHours: { start: string; end: string } | null;
  rules: PlanningRules;
  busy: readonly Busy[];
  now: Date;
  territory: Territory;
}

/**
 * Un créneau déjà proposé est-il encore libre (T4.1, PR 2b) ? Revérifié quand le dirigeant valide la réponse au
 * client : passé ou commencé → non ; sinon chaque morceau travaillé (un seul pour un créneau d'un jour, la plage de
 * chaque jour travaillé pour plusieurs jours) doit rester libre, avec la même règle que `freeSlots` (marge, N
 * interventions en même temps, agenda compté pour 1). Ne cherche pas un autre créneau : un créneau libéré plus tôt
 * ne rend pas celui-ci « pris ».
 */
export function slotStillFree(input: SlotStillFreeInput): boolean {
  const { workDays, workHours, rules, territory } = input;
  const s = input.start.getTime();
  const e = input.end.getTime();
  if (workDays.length === 0 || !workHours || e <= s || s <= input.now.getTime()) return false;
  const buf = rules.bufferMinutes * MIN;
  const occupied: Interval[] = [
    ...input.busy.filter((b) => b.kind === "MISSION").map((b): Interval => [b.start.getTime(), b.end.getTime()]),
    ...union(input.busy.filter((b) => b.kind === "AGENDA").map((b): Interval => [b.start.getTime(), b.end.getTime()])),
  ];
  const taken = ([a, b]: Interval) => peak(occupied, a - buf, b + buf) >= rules.parallelJobs;
  const first = localDate(input.start, territory);
  const last = localDate(new Date(e - 1), territory);
  if (first === last) return !taken([s, e]);
  const parts: Interval[] = [];
  for (let d = first, i = 0; d <= last && i < MAX_DAYS; d = addDays(d, 1), i++) {
    if (!workDays.includes(weekDayOf(d))) continue;
    const a = Math.max(s, zonedToUtc(d, minutesOf(workHours.start), territory).getTime());
    const b = Math.min(e, zonedToUtc(d, minutesOf(workHours.end), territory).getTime());
    if (b > a) parts.push([a, b]);
  }
  return parts.length > 0 && parts.every((p) => !taken(p));
}
