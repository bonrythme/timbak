import { pairingCodes } from "@timbak/db";
import { appDb, ownerDb, seedOrg } from "@timbak/db/testing";
import { meAdminSchema, meFieldSchema } from "@timbak/shared";
import { sql } from "drizzle-orm";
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

async function lastCode(t: T, n: number) {
  return (await t.waitForEmails(n)).at(-1)!.code;
}

async function signupAndLogin(t: T, email = uniqueEmail()) {
  const before = t.email.sent.length;
  await post(t, "/auth/signup", { organizationName: "Menuiserie Paul", displayName: "Paul", email });
  const code = await lastCode(t, before + 1);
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
    await t.waitForEmails(1);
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

  it("inscription avec un email existant : même réponse, un code part, l'entreprise ne change pas", async () => {
    const t = testServer(app.db);
    const { email } = await signupAndLogin(t);
    const before = t.email.sent.length;
    const s = await post(t, "/auth/signup", { organizationName: "Autre nom", displayName: "X", email });
    expect(s.statusCode).toBe(202);
    expect(s.json()).toEqual({ ok: true });
    const code = await lastCode(t, before + 1);
    const v = await post(t, "/auth/login/verify", { email, code });
    const me = await getMe(t, v.json().token);
    expect(me.json().organization.name).toBe("Menuiserie Paul");
    expect(me.json().user.displayName).toBe("Paul");
    await t.server.close();
  });

  it("le délai de réponse ne trahit pas l'existence d'un compte (envoi après la réponse)", async () => {
    const t = testServer(app.db, new Date(), { emailDelayMs: 400 });
    const email = uniqueEmail();
    const t0 = Date.now();
    await post(t, "/auth/signup", { organizationName: "Org", displayName: "P", email });
    expect(Date.now() - t0).toBeLessThan(250);
    await t.waitForEmails(1);
    const t1 = Date.now();
    await post(t, "/auth/login/request", { email });
    const known = Date.now() - t1;
    const t2 = Date.now();
    await post(t, "/auth/login/request", { email: uniqueEmail() });
    const unknown = Date.now() - t2;
    expect(known).toBeLessThan(250);
    expect(unknown).toBeLessThan(250);
    await t.waitForEmails(2);
    await t.server.close();
  });

  it("aucun code ni jeton n'apparaît dans les journaux", async () => {
    const t = testServer(app.db);
    const { token, email } = await signupAndLogin(t);
    await post(t, "/auth/login/request", { email });
    await t.waitForEmails(2);
    await getMe(t, token);
    const all = t.logs.join("\n");
    expect(all.length).toBeGreaterThan(0);
    for (const m of t.email.sent) expect(all).not.toContain(m.code);
    expect(all).not.toContain(token);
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
    const before = t.email.sent.length;
    await post(t, "/auth/login/request", { email: `  ${email.toUpperCase()} ` });
    const code = await lastCode(t, before + 1);
    expect(t.email.sent.at(-1)!.to).toBe(email);
    const v = await post(t, "/auth/login/verify", { email: email.toUpperCase(), code });
    expect(v.statusCode).toBe(200);
    await t.server.close();
  });

  it("mauvais code ou jeton inventé : refusé", async () => {
    const t = testServer(app.db);
    const { email } = await signupAndLogin(t);
    const before = t.email.sent.length;
    await post(t, "/auth/login/request", { email });
    const real = await lastCode(t, before + 1);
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

describe("compte de démonstration pour la relecture d'Apple (T4.3 1c, ADR-049)", () => {
  const DEMO_CODE = "482917";
  const UNTIL = "2999-12-31";

  it("activé : l'adresse de démonstration se connecte avec le code fixe, par le parcours normal", async () => {
    const email = uniqueEmail();
    const t = testServer(app.db, new Date(), { reviewDemo: { email, code: DEMO_CODE, until: UNTIL } });
    await post(t, "/auth/signup", { organizationName: "Démo Timbak", displayName: "Démo", email });
    await t.waitForEmails(1);
    expect(t.email.sent.at(-1)!.code).toBe(DEMO_CODE);
    const v = await post(t, "/auth/login/verify", { email: email.toUpperCase(), code: DEMO_CODE });
    expect(v.statusCode).toBe(200);
    // Le code ne sert qu'une fois : il faut en redemander un (même code fixe), comme pour tout le monde.
    expect((await post(t, "/auth/login/verify", { email, code: DEMO_CODE })).statusCode).toBe(401);
    await post(t, "/auth/login/request", { email });
    await t.waitForEmails(2);
    expect((await post(t, "/auth/login/verify", { email, code: DEMO_CODE })).statusCode).toBe(200);
    await t.server.close();
  });

  it("le code fixe ne vaut pour aucune autre adresse", async () => {
    const demo = uniqueEmail();
    const t = testServer(app.db, new Date(), { reviewDemo: { email: demo, code: DEMO_CODE, until: UNTIL } });
    const { email } = await signupAndLogin(t);
    await post(t, "/auth/login/request", { email });
    await t.waitForEmails(2);
    expect(t.email.sent.at(-1)!.code).not.toBe(DEMO_CODE);
    expect((await post(t, "/auth/login/verify", { email, code: DEMO_CODE })).statusCode).toBe(401);
    await t.server.close();
  });

  it("date de fin passée (heure de Paris) : le code fixe ne marche plus, un code au hasard part à sa place", async () => {
    const email = uniqueEmail();
    // 31/12/2026 à 23 h 30 à Paris = encore valable ; 1er janvier 2027 à 00 h 30 à Paris = expiré.
    const before = new Date("2026-12-31T22:30:00Z");
    const after = new Date("2027-01-01T00:30:00Z");
    const t = testServer(app.db, before, { reviewDemo: { email, code: DEMO_CODE, until: "2026-12-31" } });
    await post(t, "/auth/signup", { organizationName: "Démo Timbak", displayName: "Démo", email });
    await t.waitForEmails(1);
    expect(t.email.sent.at(-1)!.code).toBe(DEMO_CODE);
    t.clock.now = after;
    await post(t, "/auth/login/request", { email });
    await t.waitForEmails(2);
    expect(t.email.sent.at(-1)!.code).not.toBe(DEMO_CODE);
    expect((await post(t, "/auth/login/verify", { email, code: DEMO_CODE })).statusCode).toBe(401);
    await t.server.close();
  });

  it("les plafonds restent : 5 essais faux bloquent aussi le code fixe ; sans compte, rien n'est créé", async () => {
    const email = uniqueEmail();
    const t = testServer(app.db, new Date(), { reviewDemo: { email, code: DEMO_CODE, until: UNTIL } });
    await post(t, "/auth/signup", { organizationName: "Démo Timbak", displayName: "Démo", email });
    await t.waitForEmails(1);
    for (let i = 0; i < 5; i++) await post(t, "/auth/login/verify", { email, code: "000001" });
    expect((await post(t, "/auth/login/verify", { email, code: DEMO_CODE })).statusCode).toBe(401);
    const absent = uniqueEmail();
    const t2 = testServer(app.db, new Date(), { reviewDemo: { email: absent, code: DEMO_CODE, until: UNTIL } });
    await post(t2, "/auth/login/request", { email: absent });
    expect((await post(t2, "/auth/login/verify", { email: absent, code: DEMO_CODE })).statusCode).toBe(401);
    await t.server.close();
    await t2.server.close();
  });
});

describe("fuseau de l'entreprise dans /me (T4.3 1c, ADR-049)", () => {
  const settle = (o: { orgId: string; adminId: string }, territory: string, at: string) =>
    owner.db.execute(sql`insert into organization_tax_settings (organization_id, territory, is_micro, charges_vat, confirmed_rates, confirmed_by, confirmed_at)
      values (${o.orgId}, ${territory}::territory, false, 'YES', '[]'::jsonb, ${o.adminId}, ${at}::timestamptz)`);
  const pairToken = async (t: T, org: { orgId: string; adminId: string; fieldId: string }) => {
    const code = generatePairingCode();
    await owner.db.insert(pairingCodes).values({ organizationId: org.orgId, userId: org.fieldId, codeHash: pairingCodeHash(TEST_SECRET, code), expiresAt: new Date(Date.now() + DAY), createdBy: org.adminId });
    return (await post(t, "/auth/pair", { code })).json().token as string;
  };

  const loginAs = async (t: T, org: { adminId: string }) => {
    const [u] = await owner.db.execute<{ email: string }>(sql`select email from users where id = ${org.adminId}`);
    const before = t.email.sent.length;
    await post(t, "/auth/login/request", { email: u!.email });
    const code = await lastCode(t, before + 1);
    return { token: (await post(t, "/auth/login/verify", { email: u!.email, code })).json().token as string };
  };

  it("dirigeant et salarié d'une entreprise réunionnaise reçoivent Indian/Reunion (dernière confirmation), jamais le territoire", async () => {
    const t = testServer(app.db);
    const org = await seedOrg(owner, "Fuseau");
    await settle(org, "FR_METRO", "2026-10-01T08:00:00Z");
    await settle(org, "REUNION", "2026-12-01T08:00:00Z");
    const { token: adminToken } = await loginAs(t, org);
    const admin = (await getMe(t, adminToken)).json();
    expect(admin.organization.timeZone).toBe("Indian/Reunion");
    const field = await getMe(t, await pairToken(t, org));
    expect(field.json().organization.timeZone).toBe("Indian/Reunion");
    expect(field.body).not.toContain("REUNION");
    await t.server.close();
  });

  it("territoire pas encore confirmé : Paris, pour les deux rôles", async () => {
    const t = testServer(app.db);
    const org = await seedOrg(owner, "SansTerritoire");
    expect((await getMe(t, (await loginAs(t, org)).token)).json().organization.timeZone).toBe("Europe/Paris");
    expect((await getMe(t, await pairToken(t, org))).json().organization.timeZone).toBe("Europe/Paris");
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
    expect(Object.keys(body.organization)).toEqual(["name", "tradePack", "timeZone"]);
    // T3.2 : seule clé ajoutée, l'heure du serveur (écart d'horloge de l'appareil).
    expect(Object.keys(body).sort()).toEqual(["organization", "role", "serverTime", "user"]);
    expect(Number.isNaN(Date.parse(body.serverTime))).toBe(false);
    expect(me.body).not.toContain(org.orgId);
    expect((await post(t, "/auth/pair", { code })).statusCode).toBe(401);
    await t.server.close();
  });

  it("parcours complet après le durcissement (ADR-038) : code d'accès → session prolongée à l'usage → /me → déconnexion → refus", async () => {
    const start = new Date();
    const t = testServer(app.db, start);
    const org = await seedOrg(owner, "Durci");
    const code = generatePairingCode();
    await owner.db.insert(pairingCodes).values({
      organizationId: org.orgId,
      userId: org.fieldId,
      codeHash: pairingCodeHash(TEST_SECRET, code),
      expiresAt: new Date(start.getTime() + DAY),
      createdBy: org.adminId,
    });
    const p = await post(t, "/auth/pair", { code });
    expect(p.statusCode).toBe(200);
    const token = p.json().token as string;
    expect((await getMe(t, token)).json()).toEqual({ role: "FIELD", user: { id: org.fieldId, displayName: "Salarié Durci" }, organization: { name: "Entreprise Durci", tradePack: null, timeZone: "Europe/Paris" }, serverTime: expect.any(String) });
    // Utilisée au 89e jour, la session est prolongée : encore valable au 170e jour.
    t.clock.now = new Date(start.getTime() + 89 * DAY);
    expect((await getMe(t, token)).statusCode).toBe(200);
    t.clock.now = new Date(start.getTime() + 170 * DAY);
    expect((await getMe(t, token)).statusCode).toBe(200);
    expect((await post(t, "/auth/logout", {}, token)).statusCode).toBe(204);
    expect((await getMe(t, token)).statusCode).toBe(401);
    await t.server.close();
  });

  it("vérification de code : au-delà de 20 essais en 15 minutes depuis la même adresse, bloqué", async () => {
    const t = testServer(app.db);
    for (let i = 0; i < 20; i++) expect((await post(t, "/auth/login/verify", { email: uniqueEmail(), code: "123456" })).statusCode).toBe(401);
    expect((await post(t, "/auth/login/verify", { email: uniqueEmail(), code: "123456" })).statusCode).toBe(429);
    await t.server.close();
  });

  it("au-delà de 10 essais en 15 minutes depuis la même adresse : bloqué", async () => {
    const t = testServer(app.db);
    for (let i = 0; i < 10; i++) expect((await post(t, "/auth/pair", { code: "AAAA-AAAA" })).statusCode).toBe(401);
    expect((await post(t, "/auth/pair", { code: "AAAA-AAAA" })).statusCode).toBe(429);
    await t.server.close();
  });
});
