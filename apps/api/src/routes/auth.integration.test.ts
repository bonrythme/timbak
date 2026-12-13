import { pairingCodes } from "@timbak/db";
import { appDb, ownerDb, seedOrg } from "@timbak/db/testing";
import { meAdminSchema, meFieldSchema } from "@timbak/shared";
import { afterAll, describe, expect, it } from "vitest";
import { TEST_SECRET, testServer } from "../test-support.js";
import { generatePairingCode } from "../auth/crypto.js";
import { pairingCodeHash } from "./auth.js";

const owner = ownerDb();
const app = appDb();
const DAY = 24 * 3600_000;
const uniqueEmail = () => `paul-${crypto.randomUUID().slice(0, 8)}@exemple.fr`;

afterAll(async () => {
  await app.close();
  await owner.close();
});

type T = ReturnType<typeof testServer>;
const post = (t: T, url: string, payload: object, token?: string) =>
  t.server.inject({ method: "POST", url, payload, headers: token ? { authorization: `Bearer ${token}` } : {} });
const getMe = (t: T, token: string) => t.server.inject({ method: "GET", url: "/me", headers: { authorization: `Bearer ${token}` } });

async function signupAndLogin(t: T, email = uniqueEmail()) {
  await post(t, "/auth/signup", { organizationName: "Menuiserie Paul", displayName: "Paul", email });
  const code = t.email.sent.at(-1)!.code;
  const res = await post(t, "/auth/login/verify", { email, code });
  return { email, token: res.json().token as string, res };
}

describe("connexion du dirigeant", () => {
  it("inscription → code reçu → connexion → /me au format dirigeant", async () => {
    const t = testServer(app.db);
    const email = uniqueEmail();
    const s = await post(t, "/auth/signup", { organizationName: "Menuiserie Paul", displayName: "Paul", email });
    expect(s.statusCode).toBe(202);
    expect(s.json()).toEqual({ ok: true });
    expect(t.email.sent).toHaveLength(1);
    expect(t.email.sent[0]!.to).toBe(email);
    const v = await post(t, "/auth/login/verify", { email, code: t.email.sent[0]!.code });
    expect(v.statusCode).toBe(200);
    expect(v.json().token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const me = await getMe(t, v.json().token);
    expect(me.statusCode).toBe(200);
    const body = me.json();
    expect(meAdminSchema.parse(body)).toEqual(body);
    expect(body.user.email).toBe(email);
    await t.server.close();
  });

  it("inscription avec un email existant : même réponse, aucun email", async () => {
    const t = testServer(app.db);
    const { email } = await signupAndLogin(t);
    const before = t.email.sent.length;
    const s = await post(t, "/auth/signup", { organizationName: "Autre", displayName: "X", email });
    expect(s.statusCode).toBe(202);
    expect(s.json()).toEqual({ ok: true });
    expect(t.email.sent.length).toBe(before);
    await t.server.close();
  });

  it("demande de code : même réponse que l'email existe ou non", async () => {
    const t = testServer(app.db);
    const { email } = await signupAndLogin(t);
    const known = await post(t, "/auth/login/request", { email });
    const unknown = await post(t, "/auth/login/request", { email: uniqueEmail() });
    expect([known.statusCode, known.body]).toEqual([unknown.statusCode, unknown.body]);
    await t.server.close();
  });

  it("l'email est retrouvé malgré majuscules et espaces", async () => {
    const t = testServer(app.db);
    const { email } = await signupAndLogin(t);
    await post(t, "/auth/login/request", { email: `  ${email.toUpperCase()} ` });
    const code = t.email.sent.at(-1)!.code;
    expect(t.email.sent.at(-1)!.to).toBe(email);
    const v = await post(t, "/auth/login/verify", { email: email.toUpperCase(), code });
    expect(v.statusCode).toBe(200);
    await t.server.close();
  });

  it("mauvais code ou jeton inventé : refusé", async () => {
    const t = testServer(app.db);
    const { email } = await signupAndLogin(t);
    await post(t, "/auth/login/request", { email });
    const real = t.email.sent.at(-1)!.code;
    const wrong = real === "000000" ? "111111" : "000000";
    const v = await post(t, "/auth/login/verify", { email, code: wrong });
    expect(v.statusCode).toBe(401);
    expect(v.json()).toEqual({ error: "CODE_INVALIDE" });
    expect((await getMe(t, "A".repeat(43))).statusCode).toBe(401);
    await t.server.close();
  });

  it("la session expire après 90 jours sans utilisation", async () => {
    const start = new Date();
    const t = testServer(app.db, start);
    const { token } = await signupAndLogin(t);
    t.clock.now = new Date(start.getTime() + 89 * DAY);
    expect((await getMe(t, token)).statusCode).toBe(200);
    t.clock.now = new Date(start.getTime() + (89 + 91) * DAY);
    expect((await getMe(t, token)).statusCode).toBe(401);
    await t.server.close();
  });

  it("déconnexion : le jeton ne marche plus", async () => {
    const t = testServer(app.db);
    const { token } = await signupAndLogin(t);
    expect((await post(t, "/auth/logout", {}, token)).statusCode).toBe(204);
    expect((await getMe(t, token)).statusCode).toBe(401);
    await t.server.close();
  });
});

describe("connexion du salarié", () => {
  it("code d'accès → /me au format salarié, sans email ni identifiant d'entreprise", async () => {
    const t = testServer(app.db);
    const org = await seedOrg(owner, "P");
    const code = generatePairingCode();
    await owner.db.insert(pairingCodes).values({
      organizationId: org.orgId,
      userId: org.fieldId,
      codeHash: pairingCodeHash(TEST_SECRET, code),
      expiresAt: new Date(Date.now() + DAY),
      createdBy: org.adminId,
    });
    const p = await post(t, "/auth/pair", { code: `${code.slice(0, 4).toLowerCase()} ${code.slice(4).toLowerCase()}` });
    expect(p.statusCode).toBe(200);
    const me = await getMe(t, p.json().token);
    const body = me.json();
    expect(meFieldSchema.parse(body)).toEqual(body);
    expect(Object.keys(body.user)).toEqual(["id", "displayName"]);
    expect(Object.keys(body.organization)).toEqual(["name"]);
    expect(me.body).not.toContain(org.orgId);
    expect((await post(t, "/auth/pair", { code })).statusCode).toBe(401);
    await t.server.close();
  });

  it("au-delà de 10 essais en 15 minutes depuis la même adresse : bloqué", async () => {
    const t = testServer(app.db);
    for (let i = 0; i < 10; i++) expect((await post(t, "/auth/pair", { code: "AAAA-AAAA" })).statusCode).toBe(401);
    expect((await post(t, "/auth/pair", { code: "AAAA-AAAA" })).statusCode).toBe(429);
    await t.server.close();
  });
});
