import { describe, expect, it } from "vitest";
import { DEFAULT_PLANNING_RULES, type PlanningRules, type WeekDay } from "./rules.js";
import { slotStillFree, type Busy } from "./slots.js";

/* Revérification d'un créneau proposé au client, au moment où le dirigeant valide la réponse (T4.1, PR 2b). */
const WEEK: WeekDay[] = ["MON", "TUE", "WED", "THU", "FRI"];
const HOURS = { start: "08:00", end: "17:00" };
const R = (over: Partial<PlanningRules> = {}): PlanningRules => ({ ...DEFAULT_PLANNING_RULES, bufferMinutes: 0, ...over });
const re = (iso: string) => new Date(`${iso}+04:00`);
const check = (start: string, end: string, busy: Busy[], over: { rules?: PlanningRules; now?: Date } = {}) =>
  slotStillFree({ start: re(start), end: re(end), workDays: WEEK, workHours: HOURS, rules: over.rules ?? R(), busy, now: over.now ?? re("2026-12-14T10:00"), territory: "REUNION" });

describe("slotStillFree", () => {
  it("libre : rien autour", () => {
    expect(check("2026-12-17T08:00", "2026-12-17T10:00", [])).toBe(true);
  });
  it("pris par une mission ou un rendez-vous qui chevauche", () => {
    expect(check("2026-12-17T08:00", "2026-12-17T10:00", [{ start: re("2026-12-17T09:00"), end: re("2026-12-17T11:00"), kind: "MISSION" }])).toBe(false);
    expect(check("2026-12-17T08:00", "2026-12-17T10:00", [{ start: re("2026-12-17T07:00"), end: re("2026-12-17T08:30"), kind: "AGENDA" }])).toBe(false);
  });
  it("la marge compte : une mission qui finit pile au début prend le créneau si la marge est de 30 min", () => {
    const busy: Busy[] = [{ start: re("2026-12-17T07:00"), end: re("2026-12-17T08:00"), kind: "MISSION" }];
    expect(check("2026-12-17T08:00", "2026-12-17T10:00", busy)).toBe(true);
    expect(check("2026-12-17T08:00", "2026-12-17T10:00", busy, { rules: R({ bufferMinutes: 30 }) })).toBe(false);
  });
  it("deux interventions en même temps permises : une seule mission ne prend pas le créneau", () => {
    const busy: Busy[] = [{ start: re("2026-12-17T08:00"), end: re("2026-12-17T10:00"), kind: "MISSION" }];
    expect(check("2026-12-17T08:00", "2026-12-17T10:00", busy, { rules: R({ parallelJobs: 2 }) })).toBe(true);
  });
  it("passé ou commencé : plus libre", () => {
    expect(check("2026-12-14T09:00", "2026-12-14T11:00", [])).toBe(false);
    expect(check("2026-12-14T10:00", "2026-12-14T11:00", [])).toBe(false);
  });
  it("plusieurs jours : chaque journée travaillée compte, les nuits et le week-end non", () => {
    // Vendredi 18 → lundi 21 : un rendez-vous le samedi ou le soir ne gêne pas ; un rendez-vous le lundi oui.
    const start = "2026-12-18T08:00";
    const end = "2026-12-21T17:00";
    expect(check(start, end, [{ start: re("2026-12-19T09:00"), end: re("2026-12-19T12:00"), kind: "AGENDA" }])).toBe(true);
    expect(check(start, end, [{ start: re("2026-12-18T19:00"), end: re("2026-12-18T22:00"), kind: "AGENDA" }])).toBe(true);
    expect(check(start, end, [{ start: re("2026-12-21T15:00"), end: re("2026-12-21T16:00"), kind: "AGENDA" }])).toBe(false);
  });
  it("heures ou jours de travail effacés depuis : plus libre", () => {
    expect(slotStillFree({ start: re("2026-12-17T08:00"), end: re("2026-12-17T10:00"), workDays: [], workHours: HOURS, rules: R(), busy: [], now: re("2026-12-14T10:00"), territory: "REUNION" })).toBe(false);
    expect(slotStillFree({ start: re("2026-12-17T08:00"), end: re("2026-12-17T10:00"), workDays: WEEK, workHours: null, rules: R(), busy: [], now: re("2026-12-14T10:00"), territory: "REUNION" })).toBe(false);
  });
});
