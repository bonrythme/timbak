import { describe, expect, it } from "vitest";
import { DEFAULT_PLANNING_RULES } from "./rules.js";
import { buildWeek, staleAgenda, STALE_AFTER_MS, type WeekMission } from "./week.js";

const WORK = { workDays: ["MON", "TUE", "WED", "THU", "FRI"] as const, workHours: { start: "08:00", end: "17:00" } };
// Lundi 14/12/2026, 10 h à Paris (09:00Z). Délai : 1 jour travaillé → premier créneau mardi 15 à 8 h.
const NOW = new Date("2026-12-14T09:00:00Z");
const m = (o: Partial<WeekMission> & { id: string }): WeekMission => ({ title: "Pose", clientName: null, status: "A_FAIRE", scheduledOn: "2026-12-15", startsAt: null, durationMinutes: null, endsOn: null, ...o });

describe("semaine du planning", () => {
  it("7 jours ; mission avec heure le bon jour ; journées entières sur chaque jour couvert ; terminée affichée mais non bloquante", () => {
    const w = buildWeek({
      start: "2026-12-14",
      now: NOW,
      territory: "FR_METRO",
      rules: DEFAULT_PLANNING_RULES,
      ...WORK,
      missions: [
        m({ id: "a", title: "Cuisine", clientName: "Martin", scheduledOn: "2026-12-15", startsAt: new Date("2026-12-15T08:00:00Z"), durationMinutes: 120 }),
        m({ id: "b", scheduledOn: "2026-12-16", endsOn: "2026-12-17" }),
        m({ id: "c", status: "TERMINEE", scheduledOn: "2026-12-18", startsAt: new Date("2026-12-18T07:00:00Z") }),
      ],
      agendaBusy: [],
    });
    expect(w.days.map((d) => d.date)).toEqual(["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19", "2026-12-20"]);
    expect(w.days[1]!.missions).toEqual([{ id: "a", title: "Cuisine", clientName: "Martin", start: "2026-12-15T08:00:00.000Z", end: "2026-12-15T10:00:00.000Z", allDay: false, done: false }]);
    expect(w.days[2]!.missions.map((x) => [x.id, x.allDay, x.start])).toEqual([["b", true, "2026-12-15T23:00:00.000Z"]]);
    expect(w.days[3]!.missions.map((x) => x.id)).toEqual(["b"]);
    expect(w.days[4]!.missions.map((x) => [x.id, x.done, x.end])).toEqual([["c", true, "2026-12-18T08:00:00.000Z"]]);
    // Lundi : délai d'un jour → rien. Mardi : mission 9 h–11 h (heure de Paris) + marge 30 min → premier créneau 11 h 30.
    expect(w.days[0]!.free).toEqual([]);
    expect(w.days[1]!.free[0]).toEqual({ start: "2026-12-15T10:30:00.000Z", end: "2026-12-15T11:30:00.000Z" });
    // Mercredi et jeudi pris en entier (journée entière, 1 intervention à la fois).
    expect(w.days[2]!.free).toEqual([]);
    expect(w.days[3]!.free).toEqual([]);
    // Vendredi : mission terminée ne bloque pas → 8 h.
    expect(w.days[4]!.free[0]).toEqual({ start: "2026-12-18T07:00:00.000Z", end: "2026-12-18T08:00:00.000Z" });
    expect(w.days[5]!.free).toEqual([]);
    expect(w.nextFree).toEqual({ start: "2026-12-15T10:30:00.000Z", end: "2026-12-15T11:30:00.000Z" });
    expect(w.needsHours).toBe(false);
  });

  it("heures occupées de l'agenda rognées au jour ; elles bloquent les créneaux", () => {
    const w = buildWeek({
      start: "2026-12-14",
      now: NOW,
      territory: "FR_METRO",
      rules: { ...DEFAULT_PLANNING_RULES, bufferMinutes: 0 },
      ...WORK,
      missions: [],
      agendaBusy: [
        { start: new Date("2026-12-15T07:00:00Z"), end: new Date("2026-12-15T09:00:00Z") },
        { start: new Date("2026-12-16T22:00:00Z"), end: new Date("2026-12-17T01:00:00Z") },
      ],
    });
    expect(w.days[1]!.busy).toEqual([{ start: "2026-12-15T07:00:00.000Z", end: "2026-12-15T09:00:00.000Z" }]);
    expect(w.days[1]!.free[0]).toEqual({ start: "2026-12-15T09:00:00.000Z", end: "2026-12-15T10:00:00.000Z" });
    expect(w.days[2]!.busy).toEqual([{ start: "2026-12-16T22:00:00.000Z", end: "2026-12-16T23:00:00.000Z" }]);
    expect(w.days[3]!.busy).toEqual([{ start: "2026-12-16T23:00:00.000Z", end: "2026-12-17T01:00:00.000Z" }]);
  });

  it("Mémoire sans jours ou sans heures : aucun créneau et needsHours", () => {
    const w = buildWeek({ start: "2026-12-14", now: NOW, territory: "REUNION", rules: DEFAULT_PLANNING_RULES, workDays: [], workHours: null, missions: [], agendaBusy: [] });
    expect(w.needsHours).toBe(true);
    expect(w.nextFree).toBeNull();
    expect(w.days.every((d) => d.free.length === 0)).toBe(true);
  });

  it("La Réunion : journée entière de 20:00Z la veille à 20:00Z", () => {
    const w = buildWeek({ start: "2026-12-14", now: NOW, territory: "REUNION", rules: DEFAULT_PLANNING_RULES, ...WORK, missions: [m({ id: "r", scheduledOn: "2026-12-16" })], agendaBusy: [] });
    expect(w.days[2]!.missions[0]).toMatchObject({ start: "2026-12-15T20:00:00.000Z", end: "2026-12-16T20:00:00.000Z", allDay: true });
  });
});

describe("agenda non lu", () => {
  const NOW2 = new Date("2026-12-14T12:00:00Z");
  const src = (o: { label: string; createdAt: string; lastOkAt: string | null }) => ({ label: o.label, createdAt: new Date(o.createdAt), lastOkAt: o.lastOkAt ? new Date(o.lastOkAt) : null });
  it("rien tant que la dernière lecture réussie a moins de 2 h ; sinon le plus ancien", () => {
    expect(STALE_AFTER_MS).toBe(2 * 3_600_000);
    expect(staleAgenda([src({ label: "Google", createdAt: "2026-12-01T00:00:00Z", lastOkAt: "2026-12-14T10:00:01Z" })], NOW2)).toBeNull();
    expect(staleAgenda([src({ label: "Neuf", createdAt: "2026-12-14T11:00:00Z", lastOkAt: null })], NOW2)).toBeNull();
    expect(
      staleAgenda(
        [
          src({ label: "Google", createdAt: "2026-12-01T00:00:00Z", lastOkAt: "2026-12-14T09:00:00Z" }),
          src({ label: "Outlook", createdAt: "2026-12-14T08:00:00Z", lastOkAt: null }),
        ],
        NOW2,
      ),
    ).toEqual({ label: "Outlook", since: "2026-12-14T08:00:00.000Z" });
  });
});
