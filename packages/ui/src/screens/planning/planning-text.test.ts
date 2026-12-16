import { describe, expect, it } from "vitest";
import { adminWhen, timeInput, agendaReadLabel, agendaStaleLabel, dayTitle, durationText, hourText, nextFreeLabel, rangeText, terrainWhen, weekStartOf } from "./planning-text.js";

const PARIS = "Europe/Paris";
const REUNION = "Indian/Reunion";

describe("textes du planning", () => {
  it("heures « 9 h 00 » à l'heure de l'entreprise ; durées courtes", () => {
    expect(hourText("2026-12-17T08:00:00.000Z", PARIS)).toBe("9 h 00");
    expect(hourText("2026-12-17T08:00:00.000Z", REUNION)).toBe("12 h 00");
    expect(hourText("2026-07-17T06:30:00.000Z", PARIS)).toBe("8 h 30");
    expect(durationText(60)).toBe("1 h");
    expect(durationText(90)).toBe("1 h 30");
    expect(durationText(45)).toBe("45 min");
    expect(durationText(1440)).toBe("24 h");
    expect(timeInput("2026-12-17T08:00:00.000Z", PARIS)).toBe("09:00");
    expect(timeInput("2026-12-17T08:00:00.000Z", REUNION)).toBe("12:00");
    expect(rangeText({ start: "2026-12-17T08:00:00.000Z", end: "2026-12-17T09:30:00.000Z" }, PARIS)).toBe("9 h 00 – 10 h 30");
  });

  it("jours en français", () => {
    expect(dayTitle("2026-12-14")).toBe("Lundi 14");
    expect(dayTitle("2026-12-20")).toBe("Dimanche 20");
    expect(dayTitle("2027-01-01")).toBe("Vendredi 1er");
  });

  it("prochain créneau libre", () => {
    expect(nextFreeLabel({ start: "2026-12-18T08:00:00.000Z", end: "2026-12-18T09:00:00.000Z" }, PARIS)).toBe("Prochain créneau libre : vendredi 18 à 9 h 00 (1 h)");
    expect(nextFreeLabel(null, PARIS)).toBe("Aucun créneau libre dans les 60 prochains jours.");
  });

  it("agenda lu, agenda non lu", () => {
    const now = new Date("2026-12-14T10:04:00Z");
    expect(agendaReadLabel({ label: "Agenda Google", lastOkAt: "2026-12-14T10:00:00Z", lastError: null, createdAt: "2026-12-14T09:00:00Z" }, now)).toBe("Agenda Google · lu il y a 4 min");
    expect(agendaReadLabel({ label: "Perso", lastOkAt: "2026-12-14T10:03:40Z", lastError: null, createdAt: "2026-12-14T09:00:00Z" }, now)).toBe("Perso · lu à l'instant");
    expect(agendaReadLabel({ label: "Perso", lastOkAt: "2026-12-14T07:00:00Z", lastError: "INJOIGNABLE", createdAt: "2026-12-14T06:00:00Z" }, now)).toBe("Perso · lu il y a 3 h");
    expect(agendaReadLabel({ label: "Perso", lastOkAt: null, lastError: null, createdAt: "2026-12-14T10:03:00Z" }, now)).toBe("Perso · lecture en cours");
    expect(agendaReadLabel({ label: "Perso", lastOkAt: null, lastError: "PAS_UN_AGENDA", createdAt: "2026-12-14T10:03:00Z" }, now)).toBe("Perso · pas encore lu");
    expect(agendaStaleLabel({ label: "Agenda Google", since: "2026-12-14T08:00:00Z" })).toBe("Votre agenda « Agenda Google » n'a pas pu être lu depuis 2 h. Les créneaux libres peuvent être faux.");
  });

  it("début de semaine (lundi) ; carte du Mode Terrain « Mardi 17 · 8 h 30 »", () => {
    expect(weekStartOf("2026-12-17")).toBe("2026-12-14");
    expect(weekStartOf("2026-12-14")).toBe("2026-12-14");
    expect(weekStartOf("2026-12-20")).toBe("2026-12-14");
    expect(terrainWhen({ scheduledOn: "2026-12-17", startsAt: "2026-12-17T07:30:00.000Z", endsOn: null }, PARIS)).toBe("Jeudi 17 · 8 h 30");
    expect(terrainWhen({ scheduledOn: "2026-12-15", startsAt: null, endsOn: "2026-12-17" }, PARIS)).toBe("Mardi 15 → jeudi 17");
    expect(terrainWhen({ scheduledOn: "2026-12-15", startsAt: null, endsOn: null }, PARIS)).toBe("Mardi 15");
    expect(terrainWhen({ scheduledOn: null, startsAt: null, endsOn: null }, PARIS)).toBeNull();
  });
});

describe("fiche d'une mission", () => {
  it("heure et durée, ou plusieurs jours ; rien pour une date seule (la date s'affiche déjà)", () => {
    expect(adminWhen({ scheduledOn: "2026-12-17", startTime: "08:30", durationMinutes: 90, endsOn: null })).toBe("Jeudi 17 · 8 h 30 (1 h 30)");
    expect(adminWhen({ scheduledOn: "2026-12-15", startTime: null, durationMinutes: null, endsOn: "2026-12-17" })).toBe("Mardi 15 → jeudi 17");
    expect(adminWhen({ scheduledOn: "2026-12-15", startTime: null, durationMinutes: null, endsOn: null })).toBeNull();
    expect(adminWhen({ scheduledOn: null, startTime: null, durationMinutes: null, endsOn: null })).toBeNull();
  });
});
