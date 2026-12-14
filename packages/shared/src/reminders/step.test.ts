import { describe, expect, it } from "vitest";
import { isReminderHour, reminderStepDue } from "./step.js";

const due = "2027-01-15";
const at = (days: number) => new Date(Date.UTC(2027, 0, 15 + days)).toISOString().slice(0, 10);
const step = (days: number, consumed: (1 | 2 | 3)[] = []) => reminderStepDue({ dueOn: due, today: at(days), consumed });

describe("reminderStepDue — étape de relance due (J+3, J+10, J+20)", () => {
  it("rien avant J+3", () => {
    expect(step(-5)).toBeNull();
    expect(step(0)).toBeNull();
    expect(step(2)).toBeNull();
  });
  it("la plus haute étape atteinte", () => {
    expect(step(3)).toBe(1);
    expect(step(9)).toBe(1);
    expect(step(10)).toBe(2);
    expect(step(19)).toBe(2);
    expect(step(20)).toBe(3);
    expect(step(60)).toBe(3);
  });
  it("une étape consommée ne revient pas ; les étapes dépassées ne sont pas rattrapées", () => {
    expect(step(12, [1])).toBe(2);
    expect(step(12, [2])).toBeNull();
    expect(step(25, [1])).toBe(3);
    expect(step(25, [3])).toBeNull();
  });
  it("plus de relance automatique au-delà de 60 jours de retard", () => {
    expect(step(61)).toBeNull();
    expect(step(400)).toBeNull();
  });
  it("compte les jours du calendrier, même à cheval sur l'année", () => {
    expect(reminderStepDue({ dueOn: "2026-12-29", today: "2027-01-01", consumed: [] })).toBe(1);
    expect(reminderStepDue({ dueOn: "2027-02-27", today: "2027-03-09", consumed: [] })).toBe(2);
  });
});

describe("isReminderHour — à partir de 08:00 heure du territoire", () => {
  it("La Réunion : 07:59 locales non, 08:00 oui", () => {
    expect(isReminderHour(new Date("2027-01-18T03:59:00Z"), "REUNION")).toBe(false);
    expect(isReminderHour(new Date("2027-01-18T04:00:00Z"), "REUNION")).toBe(true);
    expect(isReminderHour(new Date("2027-01-18T19:59:00Z"), "REUNION")).toBe(true);
  });
  it("Métropole en hiver (UTC+1) : 07:30 non, 08:05 oui ; minuit local non", () => {
    expect(isReminderHour(new Date("2027-01-18T06:30:00Z"), "FR_METRO")).toBe(false);
    expect(isReminderHour(new Date("2027-01-18T07:05:00Z"), "FR_METRO")).toBe(true);
    expect(isReminderHour(new Date("2027-01-18T23:30:00Z"), "FR_METRO")).toBe(false);
  });
});
