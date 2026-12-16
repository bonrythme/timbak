import { appDb, ownerDb } from "@timbak/db/testing";
import { calendarBusy, companyMemory } from "@timbak/db";
import { planningWeekSchema } from "@timbak/shared";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { fakeFetcher, refreshCalendar } from "../calendar/refresh.js";
import type { AgendaConfig } from "../config.js";
import { outgoingServer, readyOrg, req, type OutT } from "../einvoice/outgoing-test-support.js";

/* T4.1 (ADR-044) — routes du planning : semaine, règles, agendas lus ; salarié refusé ; adresse jamais renvoyée. */
const app = appDb();
const owner = ownerDb();
afterAll(async () => {
  await app.close();
  await owner.close();
});

const AGENDA: AgendaConfig = { urlKey: Buffer.alloc(32, 3), feedSecret: Buffer.alloc(32, 7), publicUrl: null, fake: true };
const GOOGLE = "https://calendar.google.com/calendar/ical/paul%40exemple.fr/private-0123456789abcdef0123456789abcdef/basic.ics";
const SETTINGS = { rules: { bufferMinutes: 30, noticeDays: 1, parallelJobs: 1, defaultDurationMinutes: 60, breakStart: null, breakEnd: null }, workDays: ["MON", "TUE", "WED", "THU", "FRI"], workHours: { start: "08:00", end: "17:00" } };

async function setup() {
  const calls: string[] = [];
  let t!: OutT;
  // Lecture faite sur place et attendue (la file BullMQ en production), avec l'agenda simulé.
  t = outgoingServer(app.db, undefined, {
    agenda: AGENDA,
    calendarEnqueue: async (orgId, sourceId) => {
      calls.push(sourceId);
      await refreshCalendar({ db: app.db, urlKey: AGENDA.urlKey, fetcher: fakeFetcher(() => t.clock.now), now: () => t.clock.now }, orgId, sourceId);
    },
  });
  const a = await readyOrg(t, owner, { connect: false });
  const r = (await req(t, "POST", "/team/field-users", a.token, { displayName: "Léa" })).json() as { code: string };
  const field = (await t.server.inject({ method: "POST", url: "/auth/pair", payload: { code: r.code } })).json().token as string;
  return { t, ...a, field, calls };
}
const week = async (t: OutT, token: string, start = "2026-12-14") => planningWeekSchema.parse((await req(t, "GET", `/planning/week?start=${start}`, token)).json());

describe("Planning : routes du dirigeant", () => {
  it("salarié refusé partout (403)", async () => {
    const { t, field } = await setup();
    const id = "0b1c7d1e-3a0e-4c5f-9d7a-2f0d2a6c1b22";
    for (const [m, u, p] of [
      ["GET", "/planning/week?start=2026-12-14"],
      ["GET", "/planning/settings"],
      ["PUT", "/planning/settings", SETTINGS],
      ["GET", "/planning/calendars"],
      ["POST", "/planning/calendars", { url: GOOGLE }],
      ["POST", `/planning/calendars/${id}/remove`],
      ["POST", `/planning/calendars/${id}/refresh`],
    ] as const) {
      expect((await req(t, m, u, field, p)).statusCode, `${m} ${u}`).toBe(403);
    }
  });

  it("règles : valeurs par défaut, Mémoire vide → needsHours ; écrites, le reste de la Mémoire gardé", async () => {
    const { t, token, orgId, userId } = await setup();
    expect((await req(t, "GET", "/planning/settings", token)).json()).toEqual({ rules: SETTINGS.rules, workDays: [], workHours: null });
    expect(await week(t, token)).toMatchObject({ needsHours: true, nextFree: null, agendaStale: null });

    await owner.db.insert(companyMemory).values({ organizationId: orgId, data: { offers: [{ label: "Dépannage", usualPriceCents: 9_000 }], workDays: [], workHours: null, clientAddress: "VOUS", tone: "SOBRE" }, updatedBy: userId });
    const put = await req(t, "PUT", "/planning/settings", token, { ...SETTINGS, rules: { ...SETTINGS.rules, bufferMinutes: 45, breakStart: "12:00", breakEnd: "13:00" } });
    expect(put.statusCode).toBe(200);
    expect(put.json().rules).toMatchObject({ bufferMinutes: 45, breakStart: "12:00" });
    const [mem] = await owner.db.select().from(companyMemory).where(eq(companyMemory.organizationId, orgId));
    expect(mem!.data).toEqual({ offers: [{ label: "Dépannage", usualPriceCents: 9_000 }], workDays: SETTINGS.workDays, workHours: SETTINGS.workHours, clientAddress: "VOUS", tone: "SOBRE" });

    for (const bad of [
      { ...SETTINGS, rules: { ...SETTINGS.rules, bufferMinutes: 20 } },
      { ...SETTINGS, rules: { ...SETTINGS.rules, breakStart: "12:00" } },
      { ...SETTINGS, workHours: { start: "18:00", end: "08:00" } },
      { ...SETTINGS, workDays: ["MON", "MON"] },
      { ...SETTINGS, extra: 1 },
    ]) expect((await req(t, "PUT", "/planning/settings", token, bad)).statusCode).toBe(400);
    expect((await req(t, "GET", "/planning/week?start=14-12-2026", token)).statusCode).toBe(400);
    for (const bad of ["2026-99-99", "2026-02-30", "2030-01-07", "2020-01-06"]) expect((await req(t, "GET", `/planning/week?start=${bad}`, token)).statusCode).toBe(400);
  });

  it("semaine : mission avec heure, journée entière, créneaux décalés ; prochain créneau libre", async () => {
    const { t, token } = await setup();
    await req(t, "PUT", "/planning/settings", token, SETTINGS);
    // Mardi 15 : 9 h–11 h (Paris). Mercredi 16 : journée entière.
    await req(t, "POST", "/missions", token, { title: "Cuisine", steps: [], assignees: [], scheduledOn: "2026-12-15", startTime: "09:00", durationMinutes: 120 });
    await req(t, "POST", "/missions", token, { title: "Toiture", steps: [], assignees: [], scheduledOn: "2026-12-16" });
    const w = await week(t, token);
    expect(w.needsHours).toBe(false);
    expect(w.days[1]!.missions).toMatchObject([{ title: "Cuisine", start: "2026-12-15T08:00:00.000Z", end: "2026-12-15T10:00:00.000Z", allDay: false }]);
    expect(w.days[2]!.missions).toMatchObject([{ title: "Toiture", allDay: true }]);
    expect(w.days[2]!.free).toEqual([]);
    expect(w.nextFree).toEqual({ start: "2026-12-15T10:30:00.000Z", end: "2026-12-15T11:30:00.000Z" });
  });

  it("agendas : adresse refusée, ajout sans adresse en retour, lu, « Occupé », 4e refusé, actualiser 1 par minute, retirer", async () => {
    const { t, token, calls } = await setup();
    await req(t, "PUT", "/planning/settings", token, SETTINGS);
    for (const url of ["http://calendar.google.com/x.ics", "https://169.254.169.254/latest", "https://evil.example/basic.ics", "https://calendar.google.com:8443/x.ics", "pas une adresse"]) {
      const r = await req(t, "POST", "/planning/calendars", token, { url });
      expect([r.statusCode, r.json()]).toEqual([400, { error: "ADRESSE_REFUSEE" }]);
    }
    const add = await req(t, "POST", "/planning/calendars", token, { url: GOOGLE });
    expect(add.statusCode).toBe(201);
    const src = add.json();
    expect(src).toMatchObject({ kind: "GOOGLE", label: "Agenda Google", lastError: null });
    expect(calls).toEqual([src.id]);
    const list = await req(t, "GET", "/planning/calendars", token);
    expect(list.json()).toMatchObject([{ id: src.id, kind: "GOOGLE", lastOkAt: "2026-12-14T10:00:00.000Z", lastError: null }]);

    // Agenda simulé : rendez-vous demain 10 h–11 h (Paris) → occupé, créneau de 9 h pris (marge 30 min).
    const w = await week(t, token);
    expect(w.days[1]!.busy).toEqual([{ start: "2026-12-15T09:00:00.000Z", end: "2026-12-15T10:00:00.000Z" }]);
    expect(w.days[1]!.free[0]).toEqual({ start: "2026-12-15T07:00:00.000Z", end: "2026-12-15T08:00:00.000Z" });
    expect(w.days[1]!.free[1]).toEqual({ start: "2026-12-15T10:30:00.000Z", end: "2026-12-15T11:30:00.000Z" });

    // Actualiser : refusé dans la minute, accepté après.
    expect((await req(t, "POST", `/planning/calendars/${src.id}/refresh`, token)).statusCode).toBe(429);
    t.clock.now = new Date(t.clock.now.getTime() + 61_000);
    expect((await req(t, "POST", `/planning/calendars/${src.id}/refresh`, token)).statusCode).toBe(202);
    expect(calls).toHaveLength(2);

    await req(t, "POST", "/planning/calendars", token, { url: GOOGLE.replace("0123", "4567"), label: "Perso" });
    await req(t, "POST", "/planning/calendars", token, { url: "https://outlook.office365.com/owa/calendar/abc/def/reachcalendar.ics" });
    const fourth = await req(t, "POST", "/planning/calendars", token, { url: GOOGLE.replace("0123", "8901") });
    expect([fourth.statusCode, fourth.json()]).toEqual([409, { error: "TROP_D_AGENDAS" }]);

    // Adresse jamais renvoyée ni journalisée.
    const all = JSON.stringify((await req(t, "GET", "/planning/calendars", token)).json());
    expect(all).not.toMatch(/private-|calendar\.google|outlook\.office365|reachcalendar/);
    expect(JSON.stringify(src)).not.toMatch(/private-|calendar\.google/);
    expect(t.logs.join("")).not.toMatch(/private-0123|reachcalendar|paul%40/);

    expect((await req(t, "POST", `/planning/calendars/${src.id}/remove`, token)).statusCode).toBe(204);
    expect((await req(t, "POST", `/planning/calendars/${src.id}/remove`, token)).statusCode).toBe(404);
    expect(await owner.db.select().from(calendarBusy).where(eq(calendarBusy.sourceId, src.id))).toEqual([]);
    expect((await req(t, "DELETE", `/planning/calendars/${src.id}`, token)).statusCode).toBe(404);
  });

  it("agenda non lu depuis 2 h : carte calme avec son nom", async () => {
    const { t, token } = await setup();
    await req(t, "POST", "/planning/calendars", token, { url: GOOGLE, label: "Pro" });
    expect((await week(t, token)).agendaStale).toBeNull();
    t.clock.now = new Date(t.clock.now.getTime() + 2 * 3_600_000 + 1_000);
    expect((await week(t, token)).agendaStale).toEqual({ label: "Pro", since: "2026-12-14T10:00:00.000Z" });
  });

  it("isolation : une autre entreprise ne voit, ne retire ni n'actualise l'agenda", async () => {
    const a = await setup();
    const id = (await req(a.t, "POST", "/planning/calendars", a.token, { url: GOOGLE })).json().id as string;
    const b = await readyOrg(a.t, owner, { connect: false });
    expect((await req(a.t, "GET", "/planning/calendars", b.token)).json()).toEqual([]);
    expect((await req(a.t, "POST", `/planning/calendars/${id}/remove`, b.token)).statusCode).toBe(404);
    expect((await req(a.t, "POST", `/planning/calendars/${id}/refresh`, b.token)).statusCode).toBe(404);
    expect((await week(a.t, b.token)).days.every((d) => d.busy.length === 0)).toBe(true);
    expect((await req(a.t, "GET", "/planning/calendars", a.token)).json()).toHaveLength(1);
  });
});
