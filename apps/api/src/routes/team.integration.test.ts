import { appDb, countAs, ownerDb, seedOrg } from "@timbak/db/testing";
import { teamMemberSchema } from "@timbak/shared";
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { testServer } from "../test-support.js";

const owner = ownerDb();
const app = appDb();
afterAll(async () => {
  await app.close();
  await owner.close();
});

type T = ReturnType<typeof testServer>;
const req = (t: T, method: "GET" | "POST", url: string, token: string, payload?: object) =>
  t.server.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}) });

async function newAdmin(t: T) {
  const email = `paul-${crypto.randomUUID().slice(0, 8)}@exemple.fr`;
  const before = t.email.sent.length;
  await t.server.inject({ method: "POST", url: "/auth/signup", payload: { organizationName: "Menuiserie Paul", displayName: "Paul", email } });
  const code = (await t.waitForEmails(before + 1)).at(-1)!.code;
  const res = await t.server.inject({ method: "POST", url: "/auth/login/verify", payload: { email, code } });
  return res.json().token as string;
}

async function addFieldUser(t: T, admin: string, displayName = "Léa") {
  const res = await req(t, "POST", "/team/field-users", admin, { displayName });
  return { res, body: res.json() as { userId: string; code: string; expiresAt: string } };
}

const pair = (t: T, code: string) => t.server.inject({ method: "POST", url: "/auth/pair", payload: { code } });

describe("Mon équipe", () => {
  it("le dirigeant ajoute un salarié, qui se connecte avec le code saisi en minuscules sans tiret", async () => {
    const t = testServer(app.db);
    const admin = await newAdmin(t);
    const { res, body } = await addFieldUser(t, admin);
    expect(res.statusCode).toBe(201);
    expect(body.code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    const p = await pair(t, body.code.replace("-", "").toLowerCase());
    expect(p.statusCode).toBe(200);
    const team = await req(t, "GET", "/team", admin);
    expect(team.statusCode).toBe(200);
    const members = (team.json() as unknown[]).map((m) => teamMemberSchema.parse(m));
    expect(members.map((m) => [m.displayName, m.role, m.hasActiveSession])).toEqual(
      expect.arrayContaining([
        ["Paul", "ADMIN", true],
        ["Léa", "FIELD", true],
      ]),
    );
    await t.server.close();
  });

  it("un salarié n'a accès à aucune route de l'équipe", async () => {
    const t = testServer(app.db);
    const admin = await newAdmin(t);
    const { body } = await addFieldUser(t, admin);
    const field = (await pair(t, body.code)).json().token as string;
    for (const [m, u] of [
      ["GET", "/team"],
      ["POST", "/team/field-users"],
      ["POST", `/team/${body.userId}/pairing-code`],
      ["POST", `/team/${body.userId}/disable`],
    ] as const) {
      const r = await req(t, m, u, field, m === "POST" ? { displayName: "X" } : undefined);
      expect([u, r.statusCode]).toEqual([u, 403]);
    }
    await t.server.close();
  });

  it("un dirigeant ne voit ni ne touche les salariés d'une autre entreprise", async () => {
    const t = testServer(app.db);
    const admin = await newAdmin(t);
    const other = await seedOrg(owner, "B");
    const disable = await req(t, "POST", `/team/${other.fieldId}/disable`, admin);
    expect(disable.statusCode).toBe(404);
    expect(disable.json()).toEqual({ error: "INTROUVABLE" });
    expect((await req(t, "POST", `/team/${other.fieldId}/pairing-code`, admin)).statusCode).toBe(404);
    expect(await countAs(owner, "users", `id = '${other.fieldId}' and status = 'ACTIVE'`)).toBe(1);
    expect(await countAs(owner, "pairing_codes", `user_id = '${other.fieldId}'`)).toBe(0);
    const team = (await req(t, "GET", "/team", admin)).json() as { id: string }[];
    expect(team.map((m) => m.id)).not.toContain(other.fieldId);
    expect((await req(t, "POST", "/team/pas-un-uuid/disable", admin)).statusCode).toBe(404);
    await t.server.close();
  });

  it("couper l'accès déconnecte le salarié immédiatement", async () => {
    const t = testServer(app.db);
    const admin = await newAdmin(t);
    const { body } = await addFieldUser(t, admin);
    const field = (await pair(t, body.code)).json().token as string;
    expect((await req(t, "GET", "/me", field)).statusCode).toBe(200);
    expect((await req(t, "POST", `/team/${body.userId}/disable`, admin)).statusCode).toBe(204);
    expect((await req(t, "GET", "/me", field)).statusCode).toBe(401);
    expect(await countAs(owner, "sessions", `user_id = '${body.userId}' and revoked_at is null`)).toBe(0);
    await t.server.close();
  });

  it("un nouveau code annule l'ancien", async () => {
    const t = testServer(app.db);
    const admin = await newAdmin(t);
    const { body } = await addFieldUser(t, admin);
    const second = await req(t, "POST", `/team/${body.userId}/pairing-code`, admin);
    expect(second.statusCode).toBe(201);
    expect((await pair(t, body.code)).statusCode).toBe(401);
    expect((await pair(t, second.json().code)).statusCode).toBe(200);
    await t.server.close();
  });

  it("le dirigeant ne peut pas se couper lui-même ni recevoir un code d'accès", async () => {
    const t = testServer(app.db);
    const admin = await newAdmin(t);
    const me = (await req(t, "GET", "/me", admin)).json() as { user: { id: string } };
    const r = await req(t, "POST", `/team/${me.user.id}/disable`, admin);
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: "IMPOSSIBLE_SUR_SOI" });
    expect((await req(t, "POST", `/team/${me.user.id}/pairing-code`, admin)).statusCode).toBe(409);
    await t.server.close();
  });

  it("le code d'accès expire après 24 heures", async () => {
    const start = new Date();
    const t = testServer(app.db, start);
    const admin = await newAdmin(t);
    const { body } = await addFieldUser(t, admin);
    expect(new Date(body.expiresAt).getTime()).toBe(start.getTime() + 24 * 3600_000);
    t.clock.now = new Date(start.getTime() + 24 * 3600_000 + 1000);
    expect((await pair(t, body.code)).statusCode).toBe(401);
    await t.server.close();
  });

  it("le code d'accès n'est jamais stocké en clair", async () => {
    const t = testServer(app.db);
    const admin = await newAdmin(t);
    const { body } = await addFieldUser(t, admin);
    const raw = body.code.replace("-", "");
    const rows = await owner.db.execute<{ n: number }>(
      sql`select count(*)::int as n from pairing_codes where position(${raw}::bytea in code_hash) > 0`,
    );
    expect(rows[0]?.n).toBe(0);
    await t.server.close();
  });
});
