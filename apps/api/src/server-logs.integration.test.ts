import { appDb, ownerDb } from "@timbak/db/testing";
import { afterAll, describe, expect, it } from "vitest";
import type { AgendaConfig } from "./config.js";
import { outgoingServer, readyOrg, req } from "./einvoice/outgoing-test-support.js";

/* T4.3 1a (ADR-047) — aucun jeton dans les journaux ni dans les réponses d'erreur, même sur une adresse mal formée. */
const app = appDb();
const owner = ownerDb();
afterAll(async () => {
  await app.close();
  await owner.close();
});

const AGENDA: AgendaConfig = { urlKey: Buffer.alloc(32, 3), feedSecret: Buffer.alloc(32, 7), publicUrl: "https://api.timbak.test", fake: true };

describe("Journaux sans jeton (non-régression)", () => {
  it("adresses du flux d'agenda, bien ou mal formées, et en-tête d'authentification", async () => {
    const t = outgoingServer(app.db, undefined, { agenda: AGENDA });
    const a = await readyOrg(t, owner, { connect: false });
    // Un vrai jeton de flux, valide, et un jeton inventé de même forme.
    const feed = (await req(t, "GET", "/agenda/feed", a.token)).json() as { url: string };
    const real = new URL(feed.url).pathname.replace(/^\/agenda\//, "").replace(/\.ics$/, "");
    expect(real.length).toBeGreaterThan(30);
    const fake = "Zz9".repeat(15);
    const before = t.logs.length;
    const calls: { method: "GET" | "POST" | "DELETE"; url: string; payload?: string; headers?: Record<string, string> }[] = [];
    for (const tok of [real, fake]) {
      calls.push(
        { method: "GET", url: `/agenda/${tok}.ics` },
        { method: "GET", url: `/agenda/${tok}` },
        { method: "GET", url: `/agenda/${tok}.ics?x=1` },
        { method: "GET", url: `/agenda/${tok}%zz.ics` },
        { method: "DELETE", url: `/agenda/${tok}.ics` },
        { method: "POST", url: `/n-importe/${tok}`, payload: "x".repeat(2 * 1024 * 1024), headers: { "content-type": "application/json" } },
        { method: "POST", url: "/inbound/brevo", payload: "{}", headers: { "content-type": "application/json", authorization: `Bearer ${tok}` } },
      );
    }
    for (const c of calls) {
      const r = await t.server.inject({ method: c.method, url: c.url, remoteAddress: "10.9.0.2", ...(c.payload ? { payload: c.payload } : {}), ...(c.headers ? { headers: c.headers } : {}) });
      expect.soft(r.body.includes(real) || r.body.includes(fake), `${c.method} ${c.url.slice(0, 40)} → corps`).toBe(false);
    }
    const lines = t.logs.slice(before).join("");
    expect(lines.includes(real), "jeton réel dans les journaux").toBe(false);
    expect(lines.includes(fake), "jeton inventé dans les journaux").toBe(false);
    // On journalise bien chaque requête (masquée), on ne se tait pas.
    expect((lines.match(/"msg":"(incoming request|requête refusée avant la route)"/g) ?? []).length).toBeGreaterThanOrEqual(calls.length);
  });
});
