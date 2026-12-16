import { describe, expect, it } from "vitest";
import { heartbeatMoment } from "./clock.js";

const WEEK = ["MON", "TUE", "WED", "THU", "FRI"] as const;
const at = (iso: string) => new Date(iso);

describe("horloge du briefing et du radar (heure locale du territoire)", () => {
  it("Paris : 07:29 → pas de briefing, 07:30 → briefing (hiver)", () => {
    expect(heartbeatMoment(at("2026-12-16T06:29:00Z"), "FR_METRO", WEEK).briefing).toBe(false);
    const m = heartbeatMoment(at("2026-12-16T06:30:00Z"), "FR_METRO", WEEK);
    expect(m).toMatchObject({ today: "2026-12-16", workingDay: true, briefing: true, radar: false });
  });

  it("lendemain du passage à l'heure d'été (lundi 29/03/2027) : 07:30 = 05:30Z", () => {
    expect(heartbeatMoment(at("2027-03-29T05:29:00Z"), "FR_METRO", WEEK).briefing).toBe(false);
    expect(heartbeatMoment(at("2027-03-29T05:30:00Z"), "FR_METRO", WEEK).briefing).toBe(true);
  });

  it("lendemain du passage à l'heure d'hiver (lundi 01/11/2027) : 07:30 = 06:30Z", () => {
    expect(heartbeatMoment(at("2027-11-01T06:29:00Z"), "FR_METRO", WEEK).briefing).toBe(false);
    expect(heartbeatMoment(at("2027-11-01T06:30:00Z"), "FR_METRO", WEEK).briefing).toBe(true);
  });

  it("La Réunion : 07:30 locale = 03:30Z (pas d'heure d'été)", () => {
    expect(heartbeatMoment(at("2026-12-16T03:29:00Z"), "REUNION", WEEK).briefing).toBe(false);
    expect(heartbeatMoment(at("2026-12-16T03:30:00Z"), "REUNION", WEEK)).toMatchObject({ today: "2026-12-16", briefing: true });
  });

  it("Martinique : 16:30 locale = 20:30Z → radar ; 16:29 → pas encore", () => {
    expect(heartbeatMoment(at("2026-12-16T20:29:00Z"), "MARTINIQUE", WEEK).radar).toBe(false);
    expect(heartbeatMoment(at("2026-12-16T20:30:00Z"), "MARTINIQUE", WEEK)).toMatchObject({ today: "2026-12-16", briefing: true, radar: true });
  });

  it("jour local et non jour UTC : 23:30 locale à la Martinique le 16 = 03:30Z le 17", () => {
    expect(heartbeatMoment(at("2026-12-17T03:30:00Z"), "MARTINIQUE", WEEK).today).toBe("2026-12-16");
    expect(heartbeatMoment(at("2026-12-16T20:30:00Z"), "REUNION", WEEK).today).toBe("2026-12-17");
  });

  it("samedi : pas un jour travaillé, ni briefing ni radar", () => {
    expect(heartbeatMoment(at("2026-12-19T15:00:00Z"), "FR_METRO", WEEK)).toMatchObject({ workingDay: false, briefing: false, radar: false });
  });

  it("jours travaillés non renseignés : lundi à vendredi", () => {
    expect(heartbeatMoment(at("2026-12-19T15:00:00Z"), "FR_METRO", []).workingDay).toBe(false);
    expect(heartbeatMoment(at("2026-12-18T15:00:00Z"), "FR_METRO", []).workingDay).toBe(true);
    // Samedi travaillé si la Mémoire le dit.
    expect(heartbeatMoment(at("2026-12-19T15:00:00Z"), "FR_METRO", ["SAT"]).workingDay).toBe(true);
  });

  it("prochaine bascule : à 08:00 → 16:30 du jour ; à 17:00 → 07:30 du prochain jour travaillé", () => {
    expect(heartbeatMoment(at("2026-12-16T07:00:00Z"), "FR_METRO", WEEK).nextBoundary?.toISOString()).toBe("2026-12-16T15:30:00.000Z");
    expect(heartbeatMoment(at("2026-12-16T05:00:00Z"), "FR_METRO", WEEK).nextBoundary?.toISOString()).toBe("2026-12-16T06:30:00.000Z");
    // Vendredi 17:00 → lundi 07:30.
    expect(heartbeatMoment(at("2026-12-18T16:00:00Z"), "FR_METRO", WEEK).nextBoundary?.toISOString()).toBe("2026-12-21T06:30:00.000Z");
    // Samedi → lundi 07:30.
    expect(heartbeatMoment(at("2026-12-19T09:00:00Z"), "FR_METRO", WEEK).nextBoundary?.toISOString()).toBe("2026-12-21T06:30:00.000Z");
    // La Réunion, 17:00 locale le mercredi → jeudi 07:30 locale = 03:30Z.
    expect(heartbeatMoment(at("2026-12-16T13:00:00Z"), "REUNION", WEEK).nextBoundary?.toISOString()).toBe("2026-12-17T03:30:00.000Z");
  });
});
