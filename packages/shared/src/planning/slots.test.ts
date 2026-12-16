import { describe, expect, it } from "vitest";
import type { WeekDay } from "./rules.js";
import { DEFAULT_PLANNING_RULES, planningRulesSchema, type PlanningRules } from "./rules.js";
import { firstNoticeInstant, freeSlots, missionBusy, type Busy } from "./slots.js";
import { zonedToUtc } from "./time.js";

/*
 * Créneaux libres (T4.1, ADR-044), CLAUDE.md § 3 règle 6. Semaine de référence : lundi 14 décembre 2026.
 * La Réunion = UTC+4 toute l'année ; métropole = UTC+1 l'hiver, UTC+2 l'été.
 */
const WEEK: WeekDay[] = ["MON", "TUE", "WED", "THU", "FRI"];
const HOURS = { start: "08:00", end: "17:00" };
const R = (over: Partial<PlanningRules> = {}): PlanningRules => ({ ...DEFAULT_PLANNING_RULES, bufferMinutes: 0, ...over });
const re = (iso: string) => new Date(`${iso}+04:00`);
const paris = (iso: string, off: "+01:00" | "+02:00") => new Date(`${iso}${off}`);
const hhmm = (d: Date) => new Intl.DateTimeFormat("fr-FR", { timeZone: "Indian/Reunion", weekday: "short", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(d);

function slots(over: Partial<Parameters<typeof freeSlots>[0]> = {}) {
  return freeSlots({
    workDays: WEEK,
    workHours: HOURS,
    rules: R(),
    busy: [],
    from: re("2026-12-14T00:00"),
    to: re("2026-12-31T00:00"),
    durationMinutes: 60,
    now: re("2026-12-14T10:00"),
    territory: "REUNION",
    ...over,
  });
}
const agenda = (a: string, b: string): Busy => ({ start: re(a), end: re(b), kind: "AGENDA" });
const mission = (a: string, b: string): Busy => ({ start: re(a), end: re(b), kind: "MISSION" });

describe("règles du planning", () => {
  it("valeurs par défaut : marge 30 min, 1 jour travaillé, 1 intervention, 1 h, pas de pause", () => {
    expect(DEFAULT_PLANNING_RULES).toEqual({ bufferMinutes: 30, noticeDays: 1, parallelJobs: 1, defaultDurationMinutes: 60, breakStart: null, breakEnd: null });
  });
  it("valeurs permises seulement", () => {
    expect(planningRulesSchema.safeParse({ ...DEFAULT_PLANNING_RULES, bufferMinutes: 20 }).success).toBe(false);
    expect(planningRulesSchema.safeParse({ ...DEFAULT_PLANNING_RULES, noticeDays: 15 }).success).toBe(false);
    expect(planningRulesSchema.safeParse({ ...DEFAULT_PLANNING_RULES, parallelJobs: 6 }).success).toBe(false);
    expect(planningRulesSchema.safeParse({ ...DEFAULT_PLANNING_RULES, breakStart: "12:00" }).success).toBe(false);
    expect(planningRulesSchema.safeParse({ ...DEFAULT_PLANNING_RULES, breakStart: "13:30", breakEnd: "12:00" }).success).toBe(false);
    expect(planningRulesSchema.safeParse({ ...DEFAULT_PLANNING_RULES, breakStart: "12:00", breakEnd: "13:30" }).success).toBe(true);
  });
});

describe("créneaux libres", () => {
  it("3 par jour, 10 au total, dans l'ordre, à partir de l'ouverture du lendemain", () => {
    const s = slots();
    expect(s).toHaveLength(10);
    expect(s.map((x) => hhmm(x.start))).toEqual([
      "mar. 15 08:00", "mar. 15 09:00", "mar. 15 10:00",
      "mer. 16 08:00", "mer. 16 09:00", "mer. 16 10:00",
      "jeu. 17 08:00", "jeu. 17 09:00", "jeu. 17 10:00",
      "ven. 18 08:00",
    ]);
    expect(s[0]).toEqual({ start: new Date("2026-12-15T04:00:00Z"), end: new Date("2026-12-15T05:00:00Z") });
  });

  it("bords de plage : le dernier créneau finit à la fermeture", () => {
    const s = slots({ maxPerDay: 20, max: 20 }).filter((x) => hhmm(x.start).startsWith("mar."));
    expect(s.map((x) => hhmm(x.start))).toEqual(["mar. 15 08:00", "mar. 15 09:00", "mar. 15 10:00", "mar. 15 11:00", "mar. 15 12:00", "mar. 15 13:00", "mar. 15 14:00", "mar. 15 15:00", "mar. 15 16:00"]);
    expect(s.at(-1)!.end).toEqual(re("2026-12-15T17:00"));
  });

  it("pause exclue", () => {
    const s = slots({ rules: R({ breakStart: "12:00", breakEnd: "13:30" }), maxPerDay: 20, max: 20 }).filter((x) => hhmm(x.start).startsWith("mar."));
    expect(s.map((x) => hhmm(x.start))).toEqual(["mar. 15 08:00", "mar. 15 09:00", "mar. 15 10:00", "mar. 15 11:00", "mar. 15 13:30", "mar. 15 14:30", "mar. 15 15:30"]);
  });

  it("marge avant et après chaque occupation", () => {
    const s = slots({ rules: R({ bufferMinutes: 30 }), busy: [agenda("2026-12-15T10:00", "2026-12-15T11:00")], maxPerDay: 3 });
    expect(s.slice(0, 3).map((x) => hhmm(x.start))).toEqual(["mar. 15 08:00", "mar. 15 11:30", "mar. 15 12:30"]);
  });

  it("début aligné sur le quart d'heure", () => {
    const s = slots({ busy: [agenda("2026-12-15T08:00", "2026-12-15T10:07")] });
    expect(hhmm(s[0]!.start)).toBe("mar. 15 10:15");
  });

  it("délai « le jour même » : maintenant + marge, quart d'heure suivant", () => {
    const s = slots({ rules: R({ noticeDays: 0, bufferMinutes: 30 }), now: re("2026-12-15T09:07") });
    expect(hhmm(s[0]!.start)).toBe("mar. 15 09:45");
  });

  it("délai en jours travaillés : ouverture du N-ième jour travaillé, week-end sauté", () => {
    expect(hhmm(slots({ rules: R({ noticeDays: 2 }) })[0]!.start)).toBe("mer. 16 08:00");
    expect(hhmm(slots({ now: re("2026-12-18T10:00") })[0]!.start)).toBe("lun. 21 08:00");
    expect(firstNoticeInstant(re("2026-12-14T10:00"), 1, WEEK, HOURS, 0, "REUNION")).toEqual(re("2026-12-15T08:00"));
    expect(firstNoticeInstant(re("2026-12-14T10:00"), 1, [], HOURS, 0, "REUNION")).toBeNull();
  });

  it("mission à la journée (date seule) : toute la journée occupée ; jusqu'au dernier jour avec `endsOn`", () => {
    const day = missionBusy({ startsAt: null, durationMinutes: null, scheduledOn: "2026-12-15", endsOn: null, status: "A_FAIRE" }, R(), "REUNION");
    expect(day).toEqual([{ start: re("2026-12-15T00:00"), end: re("2026-12-16T00:00"), kind: "MISSION" }]);
    expect(hhmm(slots({ busy: day })[0]!.start)).toBe("mer. 16 08:00");
    const long = missionBusy({ startsAt: null, durationMinutes: null, scheduledOn: "2026-12-15", endsOn: "2026-12-17", status: "COMMENCEE" }, R(), "REUNION");
    expect(hhmm(slots({ busy: long })[0]!.start)).toBe("ven. 18 08:00");
  });

  it("mission avec heure : durée de la mission, sinon durée par défaut ; terminée ou annulée : rien", () => {
    const at = new Date("2026-12-15T04:30:00Z");
    expect(missionBusy({ startsAt: at, durationMinutes: 90, scheduledOn: "2026-12-15", endsOn: null, status: "A_FAIRE" }, R(), "REUNION")).toEqual([
      { start: at, end: new Date("2026-12-15T06:00:00Z"), kind: "MISSION" },
    ]);
    expect(missionBusy({ startsAt: at, durationMinutes: null, scheduledOn: "2026-12-15", endsOn: null, status: "A_FAIRE" }, R({ defaultDurationMinutes: 120 }), "REUNION")[0]!.end).toEqual(
      new Date("2026-12-15T06:30:00Z"),
    );
    expect(missionBusy({ startsAt: at, durationMinutes: 90, scheduledOn: "2026-12-15", endsOn: null, status: "TERMINEE" }, R(), "REUNION")).toEqual([]);
    expect(missionBusy({ startsAt: null, durationMinutes: null, scheduledOn: "2026-12-15", endsOn: null, status: "ANNULEE" }, R(), "REUNION")).toEqual([]);
    expect(missionBusy({ startsAt: null, durationMinutes: null, scheduledOn: null, endsOn: null, status: "A_FAIRE" }, R(), "REUNION")).toEqual([]);
  });

  it("mission commencée dont la date est passée : n'occupe rien dans le futur", () => {
    const past = missionBusy({ startsAt: null, durationMinutes: null, scheduledOn: "2026-12-07", endsOn: null, status: "COMMENCEE" }, R(), "REUNION");
    expect(slots({ busy: past })).toEqual(slots());
  });

  it("interventions en même temps : 2 → une mission seule laisse le créneau libre ; mission + agenda le bloquent", () => {
    const m = mission("2026-12-15T08:00", "2026-12-15T10:00");
    const a = agenda("2026-12-15T08:00", "2026-12-15T10:00");
    expect(hhmm(slots({ rules: R({ parallelJobs: 2 }), busy: [m] })[0]!.start)).toBe("mar. 15 08:00");
    expect(hhmm(slots({ rules: R({ parallelJobs: 2 }), busy: [m, a] })[0]!.start)).toBe("mar. 15 10:00");
    // Deux rendez-vous de l'agenda qui se chevauchent ne comptent que pour 1 (le dirigeant seul).
    expect(hhmm(slots({ rules: R({ parallelJobs: 2 }), busy: [a, agenda("2026-12-15T09:00", "2026-12-15T10:00")] })[0]!.start)).toBe("mar. 15 08:00");
  });

  it("interventions en même temps : 2 missions qui se suivent avec marge ne comptent pas pour 2 (relecture Fable)", () => {
    const busy = [mission("2026-12-15T09:00", "2026-12-15T10:00"), mission("2026-12-15T10:00", "2026-12-15T11:00")];
    expect(hhmm(slots({ workHours: { start: "09:00", end: "17:00" }, rules: R({ parallelJobs: 2, bufferMinutes: 30 }), busy, durationMinutes: 90 })[0]!.start)).toBe("mar. 15 09:00");
    // Avec 1 seule intervention à la fois : rien avant 11 h 30.
    expect(hhmm(slots({ rules: R({ parallelJobs: 1, bufferMinutes: 30 }), busy, durationMinutes: 60 })[0]!.start)).toBe("mar. 15 11:30");
  });

  it("durée plus longue que la plage : premiers jours entièrement libres consécutifs", () => {
    const s = slots({ durationMinutes: 600, busy: [agenda("2026-12-16T15:00", "2026-12-16T16:00")] });
    // Mardi + mercredi impossible (mercredi pris) ; mercredi + jeudi aussi ; jeudi + vendredi libres.
    expect(s[0]).toEqual({ start: re("2026-12-17T08:00"), end: re("2026-12-18T17:00") });
    expect(s.every((x) => x.end > x.start)).toBe(true);
  });

  it("pause réglée, durée plus longue qu'une demi-journée (relecture Fable) : journée entière libre proposée", () => {
    const rules = R({ breakStart: "12:00", breakEnd: "13:00" });
    for (const durationMinutes of [300, 480]) {
      const out = slots({ rules, durationMinutes, max: 3 });
      expect(out.map((s) => [s.start, s.end]), String(durationMinutes)).toEqual([
        [re("2026-12-15T08:00"), re("2026-12-15T17:00")],
        [re("2026-12-16T08:00"), re("2026-12-16T17:00")],
        [re("2026-12-17T08:00"), re("2026-12-17T17:00")],
      ]);
    }
    // Une heure prise dans la journée : ce jour-là n'est pas proposé.
    const busy: Busy[] = [{ start: re("2026-12-15T15:00"), end: re("2026-12-15T16:00"), kind: "MISSION" }];
    expect(slots({ rules, durationMinutes: 300, busy, max: 1 })[0]!.start).toEqual(re("2026-12-16T08:00"));
    // 4 h tient dans la matinée : créneaux ordinaires.
    expect(slots({ rules, durationMinutes: 240, max: 1 })[0]).toEqual({ start: re("2026-12-15T08:00"), end: re("2026-12-15T12:00") });
  });

  it("Mémoire sans jours ou sans heures : aucun créneau", () => {
    expect(slots({ workDays: [] })).toEqual([]);
    expect(slots({ workHours: null })).toEqual([]);
  });

  it("agenda plein toute la semaine : la semaine suivante", () => {
    const s = slots({ busy: [agenda("2026-12-14T00:00", "2026-12-19T00:00")] });
    expect(hhmm(s[0]!.start)).toBe("lun. 21 08:00");
  });

  it("La Réunion : 8 h locale = 4 h UTC toute l'année", () => {
    expect(zonedToUtc("2026-07-01", 8 * 60, "REUNION")).toEqual(new Date("2026-07-01T04:00:00Z"));
    expect(zonedToUtc("2026-01-01", 8 * 60, "REUNION")).toEqual(new Date("2026-01-01T04:00:00Z"));
  });

  it("changement d'heure en métropole (29/03/2026 et 25/10/2026) : créneaux justes, ni double ni manquant", () => {
    const all7: WeekDay[] = ["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"];
    const base = { workDays: all7, workHours: { start: "08:00", end: "10:00" }, rules: R({ noticeDays: 0 }), busy: [], durationMinutes: 60, territory: "FR_METRO" as const, maxPerDay: 5, max: 20 };
    const spring = freeSlots({ ...base, from: paris("2026-03-28T00:00", "+01:00"), to: paris("2026-03-30T00:00", "+02:00"), now: paris("2026-03-27T12:00", "+01:00") });
    expect(spring.map((x) => x.start.toISOString())).toEqual(["2026-03-28T07:00:00.000Z", "2026-03-28T08:00:00.000Z", "2026-03-29T06:00:00.000Z", "2026-03-29T07:00:00.000Z"]);
    const autumn = freeSlots({ ...base, from: paris("2026-10-24T00:00", "+02:00"), to: paris("2026-10-26T00:00", "+01:00"), now: paris("2026-10-23T12:00", "+02:00") });
    expect(autumn.map((x) => x.start.toISOString())).toEqual(["2026-10-24T06:00:00.000Z", "2026-10-24T07:00:00.000Z", "2026-10-25T07:00:00.000Z", "2026-10-25T08:00:00.000Z"]);
    // Journée entière le jour du changement d'heure : 23 h au printemps, 25 h à l'automne.
    const d1 = missionBusy({ startsAt: null, durationMinutes: null, scheduledOn: "2026-03-29", endsOn: null, status: "A_FAIRE" }, R(), "FR_METRO")[0]!;
    expect([d1.start.toISOString(), d1.end.toISOString()]).toEqual(["2026-03-28T23:00:00.000Z", "2026-03-29T22:00:00.000Z"]);
    const d2 = missionBusy({ startsAt: null, durationMinutes: null, scheduledOn: "2026-10-25", endsOn: null, status: "A_FAIRE" }, R(), "FR_METRO")[0]!;
    expect([d2.start.toISOString(), d2.end.toISOString()]).toEqual(["2026-10-24T22:00:00.000Z", "2026-10-25T23:00:00.000Z"]);
  });

  it("fenêtre respectée : rien après `to`", () => {
    const s = slots({ to: re("2026-12-16T00:00"), maxPerDay: 20 });
    expect(s.every((x) => x.end <= re("2026-12-16T00:00"))).toBe(true);
    expect(s).toHaveLength(9);
  });
});
