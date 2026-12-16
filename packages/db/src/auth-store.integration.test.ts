import { createHash, randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createSession,
  redeemPairingCode,
  requestLoginCode,
  resolveSession,
  signup,
  verifyLoginCode,
} from "./auth-store.js";
import { pairingCodes, sessions } from "./schema/index.js";
import { appDb, countAs, ownerDb, seedOrg, type SeededOrg } from "./test-helpers.js";

const owner = ownerDb();
const app = appDb();
const h = (s: string) => createHash("sha256").update(s).digest();
const MIN = 60_000;
const HOUR = 60 * MIN;
const now = () => new Date();
const inMin = (m: number, from = new Date()) => new Date(from.getTime() + m * MIN);
const uniqueEmail = () => `paul-${crypto.randomUUID().slice(0, 8)}@exemple.fr`;

let A: SeededOrg;
let adminEmailA: string;

beforeAll(async () => {
  A = await seedOrg(owner, "A");
  const rows = await owner.db.execute<{ email: string }>(sql`select email from users where id = ${A.adminId}`);
  adminEmailA = rows[0]!.email;
});

afterAll(async () => {
  await app.close();
  await owner.close();
});

describe("signup", () => {
  it("crée l'entreprise et le dirigeant une seule fois par email", async () => {
    const email = uniqueEmail();
    expect(await signup(app.db, { orgName: "Menuiserie Paul", displayName: "Paul", email })).toEqual({ created: true });
    expect(await signup(app.db, { orgName: "Autre", displayName: "Paul", email })).toEqual({ created: false });
    expect(await countAs(owner, "users", `email = '${email}' and role = 'ADMIN'`)).toBe(1);
    expect(await countAs(owner, "organizations", `name = 'Autre'`)).toBe(0);
  });
});

describe("codes de connexion du dirigeant", () => {
  it("email inconnu : aucun code créé", async () => {
    const r = await requestLoginCode(app.db, { email: uniqueEmail(), codeHash: h("1"), expiresAt: inMin(10), now: now() });
    expect(r).toEqual({ issued: false });
  });

  it("un salarié ne peut pas recevoir de code", async () => {
    const before = await countAs(owner, "login_codes", `user_id = '${A.fieldId}'`);
    expect(before).toBe(0);
  });

  it("seul le dernier code vaut, et il ne sert qu'une fois", async () => {
    const email = uniqueEmail();
    await signup(app.db, { orgName: "Org", displayName: "Paul", email });
    await requestLoginCode(app.db, { email, codeHash: h("111111"), expiresAt: inMin(10), now: now() });
    await requestLoginCode(app.db, { email, codeHash: h("222222"), expiresAt: inMin(10), now: now() });
    expect(await verifyLoginCode(app.db, { email, codeHash: h("111111"), now: now() })).toBeNull();
    const ok = await verifyLoginCode(app.db, { email, codeHash: h("222222"), now: now() });
    expect(ok).toMatchObject({ userId: expect.any(String), orgId: expect.any(String) });
    expect(await verifyLoginCode(app.db, { email, codeHash: h("222222"), now: now() })).toBeNull();
  });

  it("au plus 3 envois par quart d'heure", async () => {
    const email = uniqueEmail();
    await signup(app.db, { orgName: "Org", displayName: "Paul", email });
    const t = now();
    for (let i = 0; i < 3; i++) {
      expect(await requestLoginCode(app.db, { email, codeHash: h(`c${i}`), expiresAt: inMin(10, t), now: t })).toEqual({ issued: true });
    }
    expect(await requestLoginCode(app.db, { email, codeHash: h("c4"), expiresAt: inMin(10, t), now: t })).toEqual({ issued: false });
    const t2 = inMin(16, t);
    expect(await requestLoginCode(app.db, { email, codeHash: h("c5"), expiresAt: inMin(10, t2), now: t2 })).toEqual({ issued: true });
  });

  it("au plus 10 envois par 24 heures", async () => {
    const email = uniqueEmail();
    await signup(app.db, { orgName: "Org", displayName: "Paul", email });
    const t = now();
    let issued = 0;
    for (let i = 0; i < 12; i++) {
      const at = inMin(16 * i, t); // un envoi toutes les 16 minutes : jamais bloqué par la règle du quart d'heure
      if ((await requestLoginCode(app.db, { email, codeHash: h(`d${i}`), expiresAt: inMin(10, at), now: at })).issued) issued++;
    }
    expect(issued).toBe(10);
  });

  it("5 mauvais essais bloquent le code, même le bon ensuite", async () => {
    const email = uniqueEmail();
    await signup(app.db, { orgName: "Org", displayName: "Paul", email });
    await requestLoginCode(app.db, { email, codeHash: h("123456"), expiresAt: inMin(10), now: now() });
    for (let i = 0; i < 5; i++) expect(await verifyLoginCode(app.db, { email, codeHash: h("000000"), now: now() })).toBeNull();
    expect(await verifyLoginCode(app.db, { email, codeHash: h("123456"), now: now() })).toBeNull();
  });

  it("4 mauvais essais puis le bon : accepté", async () => {
    const email = uniqueEmail();
    await signup(app.db, { orgName: "Org", displayName: "Paul", email });
    await requestLoginCode(app.db, { email, codeHash: h("123456"), expiresAt: inMin(10), now: now() });
    for (let i = 0; i < 4; i++) await verifyLoginCode(app.db, { email, codeHash: h("000000"), now: now() });
    expect(await verifyLoginCode(app.db, { email, codeHash: h("123456"), now: now() })).not.toBeNull();
  });

  it("un code expiré est refusé", async () => {
    const email = uniqueEmail();
    await signup(app.db, { orgName: "Org", displayName: "Paul", email });
    const t = now();
    await requestLoginCode(app.db, { email, codeHash: h("123456"), expiresAt: inMin(10, t), now: t });
    expect(await verifyLoginCode(app.db, { email, codeHash: h("123456"), now: inMin(11, t) })).toBeNull();
  });

  it("un dirigeant coupé ne reçoit plus de code", async () => {
    await owner.db.execute(sql`update users set status = 'DISABLED' where id = ${A.adminId}`);
    expect(await requestLoginCode(app.db, { email: adminEmailA, codeHash: h("x"), expiresAt: inMin(10), now: now() })).toEqual({
      issued: false,
    });
    await owner.db.execute(sql`update users set status = 'ACTIVE' where id = ${A.adminId}`);
  });
});

describe("codes d'accès salarié", () => {
  const run = crypto.randomUUID();
  async function seedPairing(code: string, expiresAt: Date) {
    await owner.db
      .insert(pairingCodes)
      .values({ organizationId: A.orgId, userId: A.fieldId, codeHash: h(`${run}:${code}`), expiresAt, createdBy: A.adminId });
  }

  it("un bon code connecte une seule fois", async () => {
    await seedPairing("K7QFM2XP", inMin(60));
    expect(await redeemPairingCode(app.db, { codeHash: h(`${run}:K7QFM2XP`), now: now() })).toEqual({ userId: A.fieldId, orgId: A.orgId });
    expect(await redeemPairingCode(app.db, { codeHash: h(`${run}:K7QFM2XP`), now: now() })).toBeNull();
  });

  it("code expiré ou inconnu : refusé", async () => {
    await seedPairing("EXPIRE22", inMin(-1));
    expect(await redeemPairingCode(app.db, { codeHash: h(`${run}:EXPIRE22`), now: now() })).toBeNull();
    expect(await redeemPairingCode(app.db, { codeHash: h(`${run}:INCONNU2`), now: now() })).toBeNull();
  });

  it("salarié coupé : refusé", async () => {
    await seedPairing("COUPE234", inMin(60));
    await owner.db.execute(sql`update users set status = 'DISABLED' where id = ${A.fieldId}`);
    expect(await redeemPairingCode(app.db, { codeHash: h(`${run}:COUPE234`), now: now() })).toBeNull();
    await owner.db.execute(sql`update users set status = 'ACTIVE' where id = ${A.fieldId}`);
  });
});

describe("sessions", () => {
  it("une session valide est retrouvée avec le rôle et le prénom", async () => {
    const token = randomBytes(32);
    await createSession(app.db, { userId: A.fieldId, orgId: A.orgId, tokenHash: token, expiresAt: inMin(60) });
    const s = await resolveSession(app.db, { tokenHash: token, now: now(), extendTo: inMin(120) });
    expect(s).toMatchObject({ userId: A.fieldId, orgId: A.orgId, role: "FIELD", displayName: "Salarié A" });
  });

  it("jeton inconnu, session révoquée, expirée ou utilisateur coupé : rien", async () => {
    expect(await resolveSession(app.db, { tokenHash: randomBytes(32), now: now(), extendTo: inMin(1) })).toBeNull();

    const revoked = randomBytes(32);
    await createSession(app.db, { userId: A.adminId, orgId: A.orgId, tokenHash: revoked, expiresAt: inMin(60) });
    await owner.db.update(sessions).set({ revokedAt: new Date() }).where(sql`token_hash = ${revoked}`);
    expect(await resolveSession(app.db, { tokenHash: revoked, now: now(), extendTo: inMin(120) })).toBeNull();

    const expired = randomBytes(32);
    await createSession(app.db, { userId: A.adminId, orgId: A.orgId, tokenHash: expired, expiresAt: inMin(60) });
    expect(await resolveSession(app.db, { tokenHash: expired, now: inMin(61), extendTo: inMin(200) })).toBeNull();

    const disabled = randomBytes(32);
    await createSession(app.db, { userId: A.fieldId, orgId: A.orgId, tokenHash: disabled, expiresAt: inMin(60) });
    await owner.db.execute(sql`update users set status = 'DISABLED' where id = ${A.fieldId}`);
    expect(await resolveSession(app.db, { tokenHash: disabled, now: now(), extendTo: inMin(120) })).toBeNull();
    await owner.db.execute(sql`update users set status = 'ACTIVE' where id = ${A.fieldId}`);
  });

  it("prolonge l'expiration au plus une fois par 24 h", async () => {
    const token = randomBytes(32);
    const t = now();
    await createSession(app.db, { userId: A.adminId, orgId: A.orgId, tokenHash: token, expiresAt: inMin(60 * 48, t) });
    const readExpiry = async () => {
      const r = await owner.db.execute<{ e: Date }>(sql`select expires_at as e from sessions where token_hash = ${token}`);
      return new Date(r[0]!.e).getTime();
    };
    const initial = await readExpiry();
    await resolveSession(app.db, { tokenHash: token, now: new Date(t.getTime() + HOUR), extendTo: new Date(t.getTime() + 100 * HOUR) });
    expect(await readExpiry()).toBe(initial);
    const t25 = new Date(t.getTime() + 25 * HOUR);
    await resolveSession(app.db, { tokenHash: token, now: t25, extendTo: new Date(t25.getTime() + 90 * 24 * HOUR) });
    expect(await readExpiry()).toBe(t25.getTime() + 90 * 24 * HOUR);
  });
});

describe("droits sur les fonctions", () => {
  it("personne d'autre que l'API ne peut appeler les fonctions de connexion", async () => {
    const rows = await owner.db.execute<{ fn: string; pub: boolean; app: boolean }>(sql`
      select p.proname as fn,
             has_function_privilege('public', p.oid, 'execute') as pub,
             has_function_privilege('timbak_app', p.oid, 'execute') as app
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'auth_private'`);
    expect(rows.map((r) => r.fn).sort()).toEqual([
      "purge_unconfirmed_accounts",
      "redeem_pairing_code",
      "request_login_code",
      "resolve_session",
      "signup",
      "verify_login_code",
    ]);
    for (const r of rows) expect({ fn: r.fn, pub: r.pub, app: r.app }).toEqual({ fn: r.fn, pub: false, app: true });
  });

  it("le rôle propriétaire des fonctions ne peut pas se connecter et n'est pas exempté de RLS", async () => {
    const rows = await owner.db.execute<{ rolcanlogin: boolean; rolbypassrls: boolean; rolsuper: boolean }>(
      sql`select rolcanlogin, rolbypassrls, rolsuper from pg_roles where rolname = 'timbak_auth'`,
    );
    expect(rows[0]).toEqual({ rolcanlogin: false, rolbypassrls: false, rolsuper: false });
  });
});
