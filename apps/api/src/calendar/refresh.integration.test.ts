import { addCalendarSource, busyBetween, listCalendarSources, withOrgContext } from "@timbak/db";
import { appDb, ownerDb, seedOrg, type SeededOrg } from "@timbak/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sealToken } from "../crypto/seal.js";
import { refreshAllCalendars, refreshCalendar, type IcsFetcher, type RefreshDeps } from "./refresh.js";

/* T4.1 (ADR-044) — lecture d'un agenda : copie remplacée en entier, échec qui garde l'ancienne copie, isolation. */
const app = appDb();
const owner = ownerDb();
const KEY = Buffer.alloc(32, 9);
const NOW = new Date("2026-12-15T06:00:00Z");
const URL_A = "https://calendar.google.com/calendar/ical/a/private-secret/basic.ics";
let A: SeededOrg;
let B: SeededOrg;

const ics = (...spans: [string, string][]) =>
  ["BEGIN:VCALENDAR", "VERSION:2.0", ...spans.flatMap(([s, e], i) => ["BEGIN:VEVENT", `UID:e${i}`, `DTSTART:${s}`, `DTEND:${e}`, "SUMMARY:Privé", "END:VEVENT"]), "END:VCALENDAR", ""].join("\r\n");
const answer = (text: string): IcsFetcher => async () => ({ ok: true, text });
const deps = (fetcher: IcsFetcher, urlKey = KEY): RefreshDeps => ({ db: app.db, urlKey, fetcher, now: () => NOW });
const as = <T>(o: SeededOrg, fn: Parameters<typeof withOrgContext<T>>[2]) => withOrgContext(app.db, { orgId: o.orgId, userId: o.adminId, role: "ADMIN" }, fn);
const busyOf = (o: SeededOrg) => as(o, (tx) => busyBetween(tx, new Date("2026-12-01T00:00:00Z"), new Date("2027-06-01T00:00:00Z")));

async function source(o: SeededOrg, url = URL_A): Promise<string> {
  const r = await as(o, (tx) => addCalendarSource(tx, { kind: "GOOGLE", label: "Agenda Google", urlSealed: sealToken(url, KEY, o.orgId) }));
  if ("error" in r) throw new Error(r.error);
  return r.id;
}

beforeAll(async () => {
  A = await seedOrg(owner, "AgendaA");
  B = await seedOrg(owner, "AgendaB");
});
afterAll(async () => {
  await app.close();
  await owner.close();
});

describe("lecture d'un agenda", () => {
  it("copie remplacée en entier à chaque lecture ; l'adresse lue est celle enregistrée", async () => {
    const id = await source(A);
    const seen: string[] = [];
    const f: IcsFetcher = async (u) => {
      seen.push(u.href);
      return { ok: true, text: ics(["20261216T080000Z", "20261216T090000Z"], ["20261217T080000Z", "20261217T090000Z"]) };
    };
    expect(await refreshCalendar(deps(f), A.orgId, id)).toBe("LU");
    expect(seen).toEqual([URL_A]);
    expect((await busyOf(A)).map((b) => b.start.toISOString())).toEqual(["2026-12-16T08:00:00.000Z", "2026-12-17T08:00:00.000Z"]);
    expect(await refreshCalendar(deps(answer(ics(["20261218T080000Z", "20261218T090000Z"]))), A.orgId, id)).toBe("LU");
    expect((await busyOf(A)).map((b) => b.start.toISOString())).toEqual(["2026-12-18T08:00:00.000Z"]);
    const [s] = await as(A, (tx) => listCalendarSources(tx));
    expect(s).toMatchObject({ lastOkAt: NOW, refreshedAt: NOW, lastError: null, truncated: false });
    expect(Object.keys(s!)).not.toContain("urlSealed");
    // Une autre entreprise ne voit rien.
    expect(await busyOf(B)).toEqual([]);
  });

  it("lecture ratée : l'ancienne copie reste, l'erreur est notée par un code court", async () => {
    const id = await source(B);
    await refreshCalendar(deps(answer(ics(["20261216T080000Z", "20261216T090000Z"]))), B.orgId, id);
    expect(await refreshCalendar(deps(async () => ({ ok: false, error: "TROP_LENT" })), B.orgId, id)).toBe("TROP_LENT");
    expect(await refreshCalendar(deps(answer("BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART:x\r\n")), B.orgId, id)).toBe("ILLISIBLE");
    expect(await busyOf(B)).toHaveLength(1);
    const [s] = await as(B, (tx) => listCalendarSources(tx));
    expect(s).toMatchObject({ lastError: "ILLISIBLE" });
    // Clé changée : l'adresse ne s'ouvre plus, rien n'est lu.
    let called = false;
    expect(await refreshCalendar(deps(async () => ((called = true), { ok: true, text: "" }), Buffer.alloc(32, 1)), B.orgId, id)).toBe("CLE");
    expect(called).toBe(false);
  });

  it("adresse recopiée dans une autre entreprise : ne s'ouvre pas", async () => {
    const o = await seedOrg(owner, "AgendaC");
    const r = await withOrgContext(app.db, { orgId: o.orgId, userId: o.adminId, role: "ADMIN" }, (tx) =>
      addCalendarSource(tx, { kind: "GOOGLE", label: "Copié", urlSealed: sealToken(URL_A, KEY, A.orgId) }),
    );
    if ("error" in r) throw new Error(r.error);
    expect(await refreshCalendar(deps(answer(ics())), o.orgId, r.id)).toBe("CLE");
    // Agenda d'une autre entreprise : introuvable.
    expect(await refreshCalendar(deps(answer(ics())), A.orgId, r.id)).toBe("INTROUVABLE");
  });

  it("4e agenda refusé", async () => {
    const o = await seedOrg(owner, "AgendaD");
    for (let i = 0; i < 3; i++) await source(o);
    const r = await withOrgContext(app.db, { orgId: o.orgId, userId: o.adminId, role: "ADMIN" }, (tx) => addCalendarSource(tx, { kind: "GOOGLE", label: "4", urlSealed: sealToken(URL_A, KEY, o.orgId) }));
    expect(r).toEqual({ error: "TROP_D_AGENDAS" });
  });

  it("passage : une lecture par agenda de chaque entreprise", async () => {
    const queued: string[] = [];
    const n = await refreshAllCalendars(deps(answer(ics())), async (org, id) => void queued.push(`${org}:${id}`));
    expect(n).toBe(queued.length);
    const ids = await as(A, (tx) => listCalendarSources(tx));
    expect(queued).toContain(`${A.orgId}:${ids[0]!.id}`);
  });
});
