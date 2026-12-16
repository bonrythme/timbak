import { appDb, ownerDb } from "@timbak/db/testing";
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { testServer } from "../test-support.js";

/* T4.3 1b (ADR-048) — route « anonymiser un client » : dirigeant seul, refus clairs, fiche figée ensuite. */
const app = appDb();
const owner = ownerDb();
afterAll(async () => {
  await app.close();
  await owner.close();
});

type T = ReturnType<typeof testServer>;
type Method = "GET" | "POST" | "PUT";
const req = (t: T, method: Method, url: string, token: string, payload?: object) =>
  t.server.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}) });
const TODAY = "2026-12-16";

async function newAdmin(t: T) {
  const email = `anonyme-${crypto.randomUUID().slice(0, 8)}@exemple.fr`;
  const before = t.email.sent.length;
  await t.server.inject({ method: "POST", url: "/auth/signup", payload: { organizationName: "Atelier", displayName: "Paul", email } });
  const code = (await t.waitForEmails(before + 1)).at(-1)!.code;
  return (await t.server.inject({ method: "POST", url: "/auth/login/verify", payload: { email, code } })).json().token as string;
}
async function newField(t: T, admin: string) {
  const code = (await req(t, "POST", "/team/field-users", admin, { displayName: "Léa" })).json().code as string;
  return (await t.server.inject({ method: "POST", url: "/auth/pair", payload: { code } })).json().token as string;
}
const client = { name: "Hélène Grondin", email: "grondin@exemple.fr", phone: "0692112233", addressLine1: "3 rue du Port", addressLine2: null, postalCode: "97420", city: "Le Port", kind: "PARTICULIER", siren: null };
const line = { catalogItemId: null, label: "Pose", unit: "HEURE", qtyMilli: 1_000, unitPriceCents: 4_500, vatCategory: "NORMAL" };

describe("POST /clients/:id/anonymize", () => {
  it("anonymise, puis fiche figée : modifier/ressortir refusés, brouillons bloqués, ancien nom introuvable", async () => {
    const t = testServer(app.db, new Date(`${TODAY}T08:00:00Z`));
    const a = await newAdmin(t);
    const id = (await req(t, "POST", "/clients", a, client)).json().id as string;
    const quote = (await req(t, "POST", "/quotes", a, { clientId: id, site: "Chez Mme Grondin", note: "Portail bleu", validityDays: 30, depositBp: null, lines: [line] })).json();
    const inv = (await req(t, "POST", "/invoices", a, { clientId: id, site: "Chez Mme Grondin", operationDate: TODAY, purchaseOrder: null, paymentDays: 30, note: null, lines: [{ ...line, nature: "SERVICE" }] })).json();

    const r = await req(t, "POST", `/clients/${id}/anonymize`, a);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ id, email: null, phone: null, addressLine1: null, archived: true, anonymizedAt: expect.any(String) });
    expect(r.json().name).toMatch(/^Client anonymisé #/);
    expect((await req(t, "POST", `/clients/${id}/anonymize`, a)).statusCode).toBe(200);

    expect((await req(t, "PUT", `/clients/${id}`, a, client)).json()).toEqual({ error: "CLIENT_ANONYMISE" });
    expect((await req(t, "PUT", `/clients/${id}`, a, client)).statusCode).toBe(409);
    expect((await req(t, "POST", `/clients/${id}/restore`, a)).statusCode).toBe(409);
    expect((await req(t, "POST", `/clients/${id}/archive`, a)).statusCode).toBe(200);

    const q = (await req(t, "GET", `/quotes/${quote.id}`, a)).json();
    expect(q).toMatchObject({ site: null, note: null });
    expect(q.signBlockers).toContain("CLIENT_ANONYMISE");
    const i = (await req(t, "GET", `/invoices/${inv.id}`, a)).json();
    expect(i.site).toBeNull();
    expect(i.issueBlockers).toContain("CLIENT_ANONYMISE");

    expect((await req(t, "GET", `/search?q=grondin`, a)).json()).toEqual({ groups: [] });
  });

  it("refus 409 si une mission est ouverte ; salarié 403 ; autre entreprise 404", async () => {
    const t = testServer(app.db, new Date(`${TODAY}T08:00:00Z`));
    const a = await newAdmin(t);
    const b = await newAdmin(t);
    const field = await newField(t, a);
    const id = (await req(t, "POST", "/clients", a, client)).json().id as string;
    const m = await req(t, "POST", "/missions", a, { title: "Salle de bain", clientId: id, steps: [], scheduledOn: null, assignees: [] });
    expect(m.statusCode).toBe(201);

    const refused = await req(t, "POST", `/clients/${id}/anonymize`, a);
    expect({ s: refused.statusCode, b: refused.json() }).toEqual({ s: 409, b: { error: "MISSION_EN_COURS" } });
    expect((await req(t, "POST", `/clients/${id}/anonymize`, field)).statusCode).toBe(403);
    expect((await req(t, "POST", `/clients/${id}/anonymize`, b)).statusCode).toBe(404);
    expect((await req(t, "POST", "/clients/pas-un-id/anonymize", a)).statusCode).toBe(404);
    const [row] = await owner.db.execute<{ name: string }>(sql`select name from clients where id = ${id}`);
    expect(row?.name).toBe("Hélène Grondin");
  });
});
