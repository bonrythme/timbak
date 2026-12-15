import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MAX_BUSY_PER_SOURCE, parseBusy } from "./parse-busy.js";

/*
 * Heures occupées d'un agenda (T4.1) : fuseaux (Google, Outlook aux noms Windows), journées entières au fuseau du
 * territoire, répétitions et exceptions, événements ignorés ; jamais de titre en sortie.
 */
const fixture = (f: string) => readFileSync(new URL(`./fixtures/${f}`, import.meta.url), "utf8");
const W = { from: new Date("2026-12-14T00:00:00Z"), to: new Date("2027-04-30T00:00:00Z") };
const iso = (r: ReturnType<typeof parseBusy>) => (r.ok ? r.busy.map((b) => `${b.start.toISOString()}→${b.end.toISOString()}${b.allDay ? " jour" : ""}`) : r.error);
const cal = (...events: string[]) => ["BEGIN:VCALENDAR", "VERSION:2.0", ...events, "END:VCALENDAR", ""].join("\r\n");
const ev = (...lines: string[]) => ["BEGIN:VEVENT", ...lines, "END:VEVENT"].join("\r\n");

describe("agenda Google", () => {
  const r = parseBusy(fixture("google.ics"), { from: W.from, to: new Date("2027-01-01T00:00:00Z") }, "FR_METRO");
  it("heures occupées seulement, au bon instant ; répétition avec exception, déplacement et annulation", () => {
    expect(iso(r)).toEqual([
      // Dentiste 9 h–10 h Paris (hiver, UTC+1).
      "2026-12-17T08:00:00.000Z→2026-12-17T09:00:00.000Z",
      // Réunion hebdo du lundi : 14/12 retirée (EXDATE), 21/12 déplacée à 14 h, 28/12 annulée.
      "2026-12-21T13:00:00.000Z→2026-12-21T13:30:00.000Z",
      // Heure flottante : lue au fuseau du territoire.
      "2026-12-22T08:00:00.000Z→2026-12-22T09:00:00.000Z",
      // Noël, 2 journées entières (fin exclusive) au fuseau de la métropole.
      "2026-12-23T23:00:00.000Z→2026-12-25T23:00:00.000Z jour",
    ]);
  });
  it("jamais de titre, description ni lieu dans la sortie", () => {
    expect(r.ok && r.busy.every((b) => Object.keys(b).sort().join() === "allDay,end,start")).toBe(true);
    expect(JSON.stringify(r)).not.toMatch(/Dentiste|Secrète|Noël|Réunion/);
  });
  it("disponible (TRANSPARENT), annulé et missions Timbak ré-importées : ignorés", () => {
    const all = iso(r) as string[];
    expect(all.some((x) => x.startsWith("2026-12-18"))).toBe(false);
    expect(all.some((x) => x.startsWith("2026-12-19"))).toBe(false);
  });
  it("même fichier lu pour La Réunion : la journée entière suit le fuseau de La Réunion", () => {
    const re = parseBusy(fixture("google.ics"), { from: W.from, to: new Date("2027-01-01T00:00:00Z") }, "REUNION");
    expect(iso(re)).toContain("2026-12-23T20:00:00.000Z→2026-12-25T20:00:00.000Z jour");
    expect(iso(re)).toContain("2026-12-17T08:00:00.000Z→2026-12-17T09:00:00.000Z");
  });
});

describe("agenda Outlook (fuseau Windows)", () => {
  it("« Romance Standard Time » 9 h–10 h : 8 h UTC l'hiver (12 h à La Réunion), 7 h UTC l'été (11 h à La Réunion)", () => {
    expect(iso(parseBusy(fixture("outlook.ics"), W, "REUNION"))).toEqual([
      "2026-12-17T08:00:00.000Z→2026-12-17T09:00:00.000Z",
      "2027-04-15T07:00:00.000Z→2027-04-15T08:00:00.000Z",
    ]);
  });
});

describe("cas limites", () => {
  it("journée entière autour du changement d'heure en métropole (dimanche 28/03/2027 : 23 h)", () => {
    const r = parseBusy(cal(ev("UID:a", "DTSTART;VALUE=DATE:20270328", "DTEND;VALUE=DATE:20270329")), W, "FR_METRO");
    expect(iso(r)).toEqual(["2027-03-27T23:00:00.000Z→2027-03-28T22:00:00.000Z jour"]);
  });
  it("règle sans fin : bornée à la fenêtre ; occurrences au-delà de 5 000 coupées et signalées", () => {
    const daily = parseBusy(cal(ev("UID:d", "DTSTART:20261201T080000Z", "DTEND:20261201T083000Z", "RRULE:FREQ=DAILY")), { from: W.from, to: new Date("2026-12-24T00:00:00Z") }, "REUNION");
    expect(daily.ok && [daily.busy.length, daily.truncated]).toEqual([10, false]);
    const many = parseBusy(cal(ev("UID:m", "DTSTART:20261214T000000Z", "DTEND:20261214T000100Z", "RRULE:FREQ=MINUTELY;INTERVAL=2")), W, "REUNION");
    expect(many.ok && [many.busy.length, many.truncated]).toEqual([MAX_BUSY_PER_SOURCE, true]);
  });
  it("règle hostile depuis 1970 (chaque minute) : arrêtée par le plafond d'itérations, sans bloquer", () => {
    const t0 = Date.now();
    const r = parseBusy(cal(ev("UID:h", "DTSTART:19700101T000000Z", "DTEND:19700101T000100Z", "RRULE:FREQ=MINUTELY")), W, "REUNION");
    expect(Date.now() - t0).toBeLessThan(2_500);
    expect(r.ok && [r.busy.length, r.truncated]).toEqual([0, true]);
    // Un événement ordinaire du même fichier, lu avant la règle hostile, est gardé.
    const both = parseBusy(cal(ev("UID:a", "DTSTART:20261215T080000Z", "DTEND:20261215T090000Z"), ev("UID:h", "DTSTART:19700101T000000Z", "DTEND:19700101T000100Z", "RRULE:FREQ=MINUTELY")), W, "REUNION");
    expect(both.ok && both.busy.length).toBe(1);
  });
  it("temps de calcul borné (horloge simulée)", () => {
    let t = 0;
    const r = parseBusy(cal(ev("UID:d", "DTSTART:20200101T080000Z", "DTEND:20200101T083000Z", "RRULE:FREQ=DAILY")), W, "REUNION", () => (t += 400));
    expect(r.ok && r.truncated).toBe(true);
  });
  it("fichier abîmé : refus sans exception", () => {
    expect(parseBusy("BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART:pas-une-date\r\n", W, "REUNION")).toEqual({ ok: false, error: "ILLISIBLE" });
    expect(parseBusy("n'importe quoi", W, "REUNION")).toEqual({ ok: false, error: "ILLISIBLE" });
    // Règle invalide : tout le fichier est refusé (ical.js), sans exception ; l'ancienne copie reste en place.
    expect(parseBusy(cal(ev("UID:x", "DTSTART:20261215T080000Z", "RRULE:FREQ=WEEKLY;BYMONTH=13")), W, "REUNION")).toEqual({ ok: false, error: "ILLISIBLE" });
  });
  it("fuseau inconnu non déclaré : lu au fuseau du territoire ; fuseau IANA non déclaré : lu à ce fuseau", () => {
    const r = parseBusy(
      cal(ev("UID:a", "DTSTART;TZID=Fuseau Inconnu:20261215T080000", "DTEND;TZID=Fuseau Inconnu:20261215T090000"), ev("UID:b", "DTSTART;TZID=Europe/Paris:20261216T080000", "DTEND;TZID=Europe/Paris:20261216T090000")),
      W,
      "REUNION",
    );
    expect(iso(r)).toEqual(["2026-12-15T04:00:00.000Z→2026-12-15T05:00:00.000Z", "2026-12-16T07:00:00.000Z→2026-12-16T08:00:00.000Z"]);
  });
});
