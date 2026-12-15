import { appDb, ownerDb } from "@timbak/db/testing";
import { afterAll, describe, expect, it } from "vitest";
import { testServer } from "../test-support.js";

/* Classeur (ADR-043) — routes fiche client, résumé « Mes clients », recherche : dirigeant seul, autre entreprise : rien. */
const app = appDb();
const owner = ownerDb();
afterAll(async () => {
  await app.close();
  await owner.close();
});

type T = ReturnType<typeof testServer>;
const req = (t: T, url: string, token: string) => t.server.inject({ method: "GET", url, headers: { authorization: `Bearer ${token}` } });

async function newAdmin(t: T) {
  const email = `classeur-${crypto.randomUUID().slice(0, 8)}@exemple.fr`;
  const before = t.email.sent.length;
  await t.server.inject({ method: "POST", url: "/auth/signup", payload: { organizationName: "Atelier", displayName: "Paul", email } });
  const code = (await t.waitForEmails(before + 1)).at(-1)!.code;
  return (await t.server.inject({ method: "POST", url: "/auth/login/verify", payload: { email, code } })).json().token as string;
}
async function newField(t: T, admin: string) {
  const code = (await t.server.inject({ method: "POST", url: "/team/field-users", headers: { authorization: `Bearer ${admin}` }, payload: { displayName: "Léa" } })).json().code as string;
  return (await t.server.inject({ method: "POST", url: "/auth/pair", payload: { code } })).json().token as string;
}
async function newClient(t: T, token: string, name: string): Promise<string> {
  return (await t.server.inject({ method: "POST", url: "/clients", headers: { authorization: `Bearer ${token}` }, payload: { name, email: null, phone: null, addressLine1: null, addressLine2: null, postalCode: null, city: null } })).json().id as string;
}

describe("routes du classeur", () => {
  it("fiche client, section complète, résumé et recherche pour le dirigeant", async () => {
    const t = testServer(app.db, new Date("2026-12-15T08:00:00Z"));
    const a = await newAdmin(t);
    const id = await newClient(t, a, "Hélène Grondin");
    const o = await req(t, `/clients/${id}/overview`, a);
    expect(o.statusCode).toBe(200);
    expect(o.json()).toMatchObject({ client: { id, name: "Hélène Grondin" }, totals: { year: 2026, invoicedCents: 0, dueCents: 0, dueCount: 0 }, sections: [] });
    expect((await req(t, `/clients/${id}/overview?section=INVOICES`, a)).statusCode).toBe(200);
    expect((await req(t, `/clients/${id}/overview?section=NIMPORTE`, a)).statusCode).toBe(400);
    const s = await req(t, "/clients?summary=1", a);
    expect(s.json().summaries).toEqual([expect.objectContaining({ clientId: id, dueCount: 0 })]);
    const r = await req(t, `/search?q=${encodeURIComponent("helene")}`, a);
    expect(r.statusCode).toBe(200);
    expect(r.json().groups).toEqual([{ key: "CLIENTS", items: [expect.objectContaining({ id, label: "Hélène Grondin" })] }]);
  });

  it("saisie refusée : vide, trop longue, caractère de contrôle", async () => {
    const t = testServer(app.db, new Date());
    const a = await newAdmin(t);
    for (const q of ["", "a", "x".repeat(81), "ab%00"]) expect({ q, s: (await req(t, `/search?q=${q}`, a)).statusCode }).toEqual({ q, s: 400 });
    expect((await req(t, "/search", a)).statusCode).toBe(400);
  });

  it("salarié : 403 partout ; autre entreprise : 404 et rien trouvé", async () => {
    const t = testServer(app.db, new Date());
    const a = await newAdmin(t);
    const b = await newAdmin(t);
    const id = await newClient(t, a, "Zoé Unique");
    const field = await newField(t, a);
    for (const u of [`/clients/${id}/overview`, "/search?q=zoe", "/clients?summary=1"]) expect({ u, s: (await req(t, u, field)).statusCode }).toEqual({ u, s: 403 });
    expect((await req(t, `/clients/${id}/overview`, b)).statusCode).toBe(404);
    expect((await req(t, "/clients/pas-un-id/overview", a)).statusCode).toBe(404);
    expect((await req(t, "/search?q=zoe", b)).json()).toEqual({ groups: [] });
    expect((await req(t, "/clients?summary=1", b)).json().summaries).toEqual([]);
  });
});
