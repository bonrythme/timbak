import { appDb, ownerDb } from "@timbak/db/testing";
import { organizations } from "@timbak/db";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { feedToken } from "../calendar/feed.js";
import type { AgendaConfig } from "../config.js";
import { outgoingServer, readyOrg, req, type OutT } from "../einvoice/outgoing-test-support.js";

/* T4.1 (ADR-044) — flux publié des missions : lien du dirigeant, route publique, refus identiques, contenu minimal. */
const app = appDb();
const owner = ownerDb();
afterAll(async () => {
  await app.close();
  await owner.close();
});

const SECRET = Buffer.alloc(32, 7);
const AGENDA: AgendaConfig = { urlKey: Buffer.alloc(32, 3), feedSecret: SECRET, publicUrl: "https://api.timbak.test", fake: true };

async function setup(agenda: AgendaConfig = AGENDA) {
  const t = outgoingServer(app.db, undefined, { agenda });
  const a = await readyOrg(t, owner, { connect: false });
  await owner.db.update(organizations).set({ tradePack: "CHANTIER" }).where(eq(organizations.id, a.orgId));
  return { t, ...a };
}
const pathOf = (url: string) => new URL(url).pathname;
const get = (t: OutT, path: string, ip = "10.9.0.1") => t.server.inject({ method: "GET", url: path, remoteAddress: ip });
async function mission(t: OutT, token: string, body: object) {
  const r = await req(t, "POST", "/missions", token, { steps: [], assignees: [], ...body });
  expect(r.statusCode).toBe(201);
  return r.json().id as string;
}

describe("Flux publié des missions", () => {
  it("lien du dirigeant : créé à la demande, stable, en-têtes protecteurs ; salarié refusé", async () => {
    const { t, token } = await setup();
    const v = await req(t, "GET", "/agenda/feed", token);
    expect(v.statusCode).toBe(200);
    expect(v.headers["cache-control"]).toBe("no-store");
    const body = v.json();
    expect(body).toMatchObject({ active: true, available: true, showTitles: false });
    expect(body.url).toMatch(/^https:\/\/api\.timbak\.test\/agenda\/[A-Za-z0-9_-]{43}\.ics$/);
    expect((await req(t, "GET", "/agenda/feed", token)).json().url).toBe(body.url);

    const r = (await req(t, "POST", "/team/field-users", token, { displayName: "Léa" })).json() as { code: string };
    const field = (await t.server.inject({ method: "POST", url: "/auth/pair", payload: { code: r.code } })).json().token as string;
    for (const [m, u, p] of [["GET", "/agenda/feed"], ["POST", "/agenda/feed/renew"], ["POST", "/agenda/feed/revoke"], ["PUT", "/agenda/feed", { showTitles: true }]] as const) {
      expect((await req(t, m, u, field, p)).statusCode).toBe(403);
    }
  });

  it("contenu : titre neutre par défaut, vrai titre sur demande ; annulée et hors fenêtre absentes ; échappement", async () => {
    const { t, token } = await setup();
    // Horloge des tests : 14/12/2026. Fenêtre : 30 jours avant, 120 jours après.
    const timed = await mission(t, token, { title: "Salle de bain; Martin, étage", scheduledOn: "2026-12-17", startTime: "08:30", durationMinutes: 90 });
    const allDay = await mission(t, token, { title: "Toiture Durand", scheduledOn: "2026-12-18", endsOn: "2026-12-20" });
    const noTime = await mission(t, token, { title: "Sans heure", scheduledOn: "2026-11-20" });
    const cancelled = await mission(t, token, { title: "Annulée", scheduledOn: "2026-12-19" });
    expect((await req(t, "POST", `/missions/${cancelled}/status`, token, { to: "ANNULEE" })).statusCode).toBe(200);
    const old = await mission(t, token, { title: "Trop ancienne", scheduledOn: "2026-11-10" });
    const far = await mission(t, token, { title: "Trop lointaine", scheduledOn: "2027-05-01" });
    await mission(t, token, { title: "Pas de date" });

    const path = pathOf((await req(t, "GET", "/agenda/feed", token)).json().url);
    const r = await get(t, path);
    expect(r.statusCode).toBe(200);
    expect(r.headers["content-type"]).toBe("text/calendar; charset=utf-8");
    expect(r.headers["x-robots-tag"]).toBe("noindex, nofollow");
    expect(r.headers["referrer-policy"]).toBe("no-referrer");
    expect(r.headers["cache-control"]).toBe("no-store");
    expect(r.headers["x-content-type-options"]).toBe("nosniff");
    const ics = r.body;
    expect(ics).toContain(`UID:timbak-${timed}\r\n`);
    expect(ics).toContain("DTSTART:20261217T073000Z\r\nDTEND:20261217T090000Z\r\n");
    expect(ics).toContain(`UID:timbak-${allDay}\r\n`);
    expect(ics).toContain("DTSTART;VALUE=DATE:20261218\r\nDTEND;VALUE=DATE:20261221\r\n");
    expect(ics).toContain(`UID:timbak-${noTime}\r\n`);
    for (const id of [cancelled, old, far]) expect(ics).not.toContain(id);
    expect(ics.match(/BEGIN:VEVENT/g)).toHaveLength(3);
    expect(ics.match(/SUMMARY:Chantier · Timbak\r\n/g)).toHaveLength(3);
    for (const word of ["Martin", "Durand", "Garage", "Rivière", "LOCATION", "DESCRIPTION", "ATTENDEE"]) expect(ics).not.toContain(word);

    const on = await req(t, "PUT", "/agenda/feed", token, { showTitles: true });
    expect(on.json()).toMatchObject({ showTitles: true, url: `https://api.timbak.test${path}` });
    const titled = (await get(t, path)).body;
    expect(titled).toContain("SUMMARY:Salle de bain\\; Martin\\, étage\r\n");
    expect(titled).toContain("SUMMARY:Toiture Durand\r\n");
    expect((await req(t, "PUT", "/agenda/feed", token, { showTitles: "oui" })).statusCode).toBe(400);
  });

  it("refus identiques : jeton d'avant, lien coupé, jeton tronqué, autre clé ; jeton jamais journalisé", async () => {
    const { t, token, orgId } = await setup();
    await mission(t, token, { title: "Pose", scheduledOn: "2026-12-16" });
    const first = pathOf((await req(t, "GET", "/agenda/feed", token)).json().url);
    expect((await get(t, first)).statusCode).toBe(200);

    const renewed = (await req(t, "POST", "/agenda/feed/renew", token)).json();
    const second = pathOf(renewed.url);
    expect(second).not.toBe(first);
    expect((await get(t, second)).statusCode).toBe(200);

    const refusals = [
      first, // version d'avant
      second.replace(/\.ics$/, ""), // sans extension
      second.slice(0, -6) + ".ics", // tronqué
      `/agenda/${feedToken(Buffer.alloc(32, 8), orgId, 2)}.ics`, // autre clé
      `/agenda/${"A".repeat(43)}.ics`,
      "/agenda/..%2F..%2Fetc.ics",
    ];
    const revoked = (await req(t, "POST", "/agenda/feed/revoke", token)).json();
    expect(revoked).toMatchObject({ active: false, url: null });
    refusals.push(second); // lien coupé
    const seen = new Set<string>();
    for (const p of refusals) {
      const r = await get(t, p);
      expect(r.statusCode).toBe(404);
      expect(r.headers["x-robots-tag"]).toBe("noindex, nofollow");
      expect(r.headers["cache-control"]).toBe("no-store");
      seen.add(r.body);
    }
    expect([...seen]).toEqual([JSON.stringify({ error: "INTROUVABLE" })]);

    // Nouveau lien après coupure : réactivé, version suivante.
    const back = (await req(t, "POST", "/agenda/feed/renew", token)).json();
    expect(back.active).toBe(true);
    expect((await get(t, pathOf(back.url))).statusCode).toBe(200);
    expect((await get(t, second)).statusCode).toBe(404);

    const logs = t.logs.join("");
    expect(logs).toContain("/agenda/:file");
    for (const p of [first, second, pathOf(back.url)]) expect(logs).not.toContain(p.slice(8, 40));
  });

  it("limite par adresse : 61e lecture en une minute refusée, une autre adresse passe", async () => {
    const { t, token } = await setup();
    const path = pathOf((await req(t, "GET", "/agenda/feed", token)).json().url);
    for (let i = 0; i < 60; i++) expect((await get(t, path, "10.9.1.1")).statusCode).toBe(200);
    const r = await get(t, path, "10.9.1.1");
    expect(r.statusCode).toBe(429);
    expect(r.headers["cache-control"]).toBe("no-store");
    expect((await get(t, path, "10.9.1.2")).statusCode).toBe(200);
    t.clock.now = new Date(t.clock.now.getTime() + 61_000);
    expect((await get(t, path, "10.9.1.1")).statusCode).toBe(200);
  });

  it("sans adresse publique configurée : lien indisponible, aucune adresse renvoyée", async () => {
    const { t, token } = await setup({ ...AGENDA, publicUrl: null });
    expect((await req(t, "GET", "/agenda/feed", token)).json()).toMatchObject({ available: false, url: null, active: true });
  });
});
