import { recordAiUsage, withOrgContext } from "@timbak/db";
import { appDb, ownerDb } from "@timbak/db/testing";
import { aiBudgetDtoSchema, monthKey } from "@timbak/shared";
import { afterAll, describe, expect, it } from "vitest";
import { testServer } from "../test-support.js";

const app = appDb();
const owner = ownerDb();
afterAll(async () => {
  await app.close();
  await owner.close();
});

type T = ReturnType<typeof testServer>;
const req = (t: T, method: "GET" | "POST", url: string, token: string | null, payload?: object) =>
  t.server.inject({ method, url, headers: token ? { authorization: `Bearer ${token}` } : {}, ...(payload ? { payload } : {}) });

async function newAdmin(t: T) {
  const email = `budget-${crypto.randomUUID().slice(0, 8)}@exemple.fr`;
  const before = t.email.sent.length;
  await t.server.inject({ method: "POST", url: "/auth/signup", payload: { organizationName: "Plomberie", displayName: "Marie", email } });
  const code = (await t.waitForEmails(before + 1)).at(-1)!.code;
  const token = (await t.server.inject({ method: "POST", url: "/auth/login/verify", payload: { email, code } })).json().token as string;
  const orgId = (await req(t, "GET", "/me", token)).json().organization.id as string;
  return { token, orgId };
}
async function newField(t: T, admin: string) {
  const res = (await req(t, "POST", "/team/field-users", admin, { displayName: "Léa" })).json() as { code: string; user?: { id: string }; userId?: string };
  const token = (await t.server.inject({ method: "POST", url: "/auth/pair", payload: { code: res.code } })).json().token as string;
  return token;
}
const spend = (orgId: string, outputTokens: number) =>
  withOrgContext(app.db, { orgId, role: "SYSTEM" }, (tx) =>
    recordAiUsage(tx, { orgId, provider: "MISTRAL", model: "mistral-small-latest", task: "test", inputTokens: 0, outputTokens, audioSeconds: 0, priceVersion: "2026-12-13" }),
  );

describe("GET /ai/budget", () => {
  it("dirigeant : 200 et schéma valide (solo : 3 €)", async () => {
    const t = testServer(app.db);
    const a = await newAdmin(t);
    const res = await req(t, "GET", "/ai/budget", a.token);
    expect(res.statusCode).toBe(200);
    expect(aiBudgetDtoSchema.parse(res.json())).toEqual({ state: "NORMAL", percentBp: 0, usedCentimes: 0, capCentimes: 300, month: monthKey(new Date()) });
  });

  it("salarié : 403 ; sans session : 401", async () => {
    const t = testServer(app.db);
    const a = await newAdmin(t);
    const field = await newField(t, a.token);
    expect((await req(t, "GET", "/ai/budget", field)).statusCode).toBe(403);
    expect((await req(t, "GET", "/ai/budget", null)).statusCode).toBe(401);
  });

  it("orgA ne voit que sa consommation ; 80 % → ALERTE", async () => {
    const t = testServer(app.db);
    const a = await newAdmin(t);
    const b = await newAdmin(t);
    await spend(b.orgId, 4_000_000); // 264 c chez B
    await spend(a.orgId, 3_700_000); // 245 c chez A (≥ 240 c = 80 % de 300 c)
    const ra = (await req(t, "GET", "/ai/budget", a.token)).json();
    expect(ra).toMatchObject({ state: "ALERTE", usedCentimes: 245, capCentimes: 300 });
    const rb = (await req(t, "GET", "/ai/budget", b.token)).json();
    expect(rb).toMatchObject({ usedCentimes: 264 });
  });

  it("plafond : +1 € par salarié actif, salarié désactivé non compté", async () => {
    const t = testServer(app.db);
    const a = await newAdmin(t);
    await newField(t, a.token);
    expect((await req(t, "GET", "/ai/budget", a.token)).json().capCentimes).toBe(400);
    const team = (await req(t, "GET", "/team", a.token)).json() as { id: string; role: string }[] | { members: { id: string; role: string }[] };
    const members = Array.isArray(team) ? team : team.members;
    const fieldId = members.find((m) => m.role === "FIELD")!.id;
    expect((await req(t, "POST", `/team/${fieldId}/disable`, a.token)).statusCode).toBeLessThan(300);
    expect((await req(t, "GET", "/ai/budget", a.token)).json().capCentimes).toBe(300);
  });
});
