import { pairingCodes } from "@timbak/db";
import { appDb, ownerDb, seedOrg } from "@timbak/db/testing";
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { generatePairingCode } from "../auth/crypto.js";
import { TEST_SECRET, testServer } from "../test-support.js";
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
const SUSPENDED = { error: "ACCES_SUSPENDU", message: "Accès suspendu" };

async function signupAndLogin(t: T, email = uniqueEmail(), organizationName = "Menuiserie Paul") {
  const before = t.email.sent.length;
  await post(t, "/auth/signup", { organizationName, displayName: "Paul", email });
  const code = (await t.waitForEmails(before + 1)).at(-1)!.code;
  const res = await post(t, "/auth/login/verify", { email, code });
  return { email, token: res.json().token as string };
}

async function waitFor(check: () => boolean) {
  for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 20));
}

describe("accès suspendus (BLOCKED_EMAILS)", () => {
  it("une session déjà ouverte est refusée en 403 « Accès suspendu », puis rendue quand l'email sort de la liste", async () => {
    const free = testServer(app.db);
    const { email, token } = await signupAndLogin(free);
    expect((await getMe(free, token)).statusCode).toBe(200);

    // Majuscules et espaces ignorés dans la liste.
    const t = testServer(app.db, new Date(), { blockedEmails: [" autre@exemple.fr", `  ${email.toUpperCase()} `] });
    const me = await getMe(t, token);
    expect(me.statusCode).toBe(403);
    expect(me.json()).toEqual(SUSPENDED);
    expect((await post(t, "/auth/logout", {}, token)).statusCode).toBe(403);

    // Rien n'est effacé : hors de la liste, la même session remarche.
    expect((await getMe(free, token)).statusCode).toBe(200);
    await free.server.close();
    await t.server.close();
  });

  it("connexion refusée : demande de code, vérification du code et inscription, sans aucun code envoyé", async () => {
    const free = testServer(app.db);
    const { email } = await signupAndLogin(free);
    const before = free.email.sent.length;
    await post(free, "/auth/login/request", { email });
    const code = (await free.waitForEmails(before + 1)).at(-1)!.code;
    await free.server.close();

    const t = testServer(app.db, new Date(), { blockedEmails: [email] });
    for (const [url, payload] of [
      ["/auth/login/request", { email: ` ${email.toUpperCase()}` }],
      ["/auth/login/verify", { email, code }],
      ["/auth/signup", { organizationName: "Autre", displayName: "Paul", email }],
    ] as const) {
      const res = await post(t, url, payload);
      expect(res.statusCode, url).toBe(403);
      expect(res.json()).toEqual(SUSPENDED);
    }
    await new Promise((r) => setTimeout(r, 100));
    expect(t.email.sent).toHaveLength(0);
    await t.server.close();
  });

  it("les autres comptes ne sont pas touchés", async () => {
    const t = testServer(app.db, new Date(), { blockedEmails: ["bloque@exemple.fr"] });
    const { token } = await signupAndLogin(t);
    expect((await getMe(t, token)).statusCode).toBe(200);
    await t.server.close();
  });

  it("salarié avec un email suspendu : code d'accès refusé, et sa session ouverte aussi", async () => {
    const org = await seedOrg(owner, "Bloque");
    const fieldEmail = uniqueEmail();
    await owner.db.execute(sql`update users set email = ${fieldEmail} where id = ${org.fieldId}`);
    const pair = async (t: T) => {
      const code = generatePairingCode();
      await owner.db.insert(pairingCodes).values({ organizationId: org.orgId, userId: org.fieldId, codeHash: pairingCodeHash(TEST_SECRET, code), expiresAt: new Date(Date.now() + DAY), createdBy: org.adminId });
      return post(t, "/auth/pair", { code });
    };
    const free = testServer(app.db);
    const token = (await pair(free)).json().token as string;
    await free.server.close();

    const t = testServer(app.db, new Date(), { blockedEmails: [fieldEmail] });
    expect((await getMe(t, token)).json()).toEqual(SUSPENDED);
    const res = await pair(t);
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual(SUSPENDED);
    await t.server.close();
  });
});

describe("alerte d'inscription (ADMIN_NOTIFY_EMAIL)", () => {
  it("nouveau compte dirigeant : un email part à l'adresse d'alerte avec entreprise, dirigeant, email et date", async () => {
    const t = testServer(app.db, new Date("2026-12-19T12:00:00Z"), { adminNotifyEmail: "nicolas@timbak.test" });
    const email = uniqueEmail();
    await signupAndLogin(t, email, "Boulangerie Rose");
    await waitFor(() => t.email.sentEmails.length > 0);
    expect(t.email.sentEmails).toHaveLength(1);
    const msg = t.email.sentEmails[0]!;
    expect(msg.to).toBe("nicolas@timbak.test");
    expect(msg.text).toContain("Entreprise : Boulangerie Rose");
    expect(msg.text).toContain("Dirigeant : Paul");
    expect(msg.text).toContain(`Email : ${email}`);
    expect(msg.text).toContain("19 décembre 2026 à 13:00 (heure de Paris)");
    expect(msg.text).toContain("16:00 à La Réunion");
    await t.server.close();
  });

  it("inscription avec un email déjà inscrit : aucune alerte (aucun compte créé)", async () => {
    const t = testServer(app.db, new Date(), { adminNotifyEmail: "nicolas@timbak.test" });
    const { email } = await signupAndLogin(t);
    await waitFor(() => t.email.sentEmails.length > 0);
    expect(t.email.sentEmails).toHaveLength(1);
    const before = t.email.sent.length;
    await post(t, "/auth/signup", { organizationName: "Autre", displayName: "Paul", email });
    await t.waitForEmails(before + 1);
    await new Promise((r) => setTimeout(r, 100));
    expect(t.email.sentEmails).toHaveLength(1);
    await t.server.close();
  });

  it("sans ADMIN_NOTIFY_EMAIL : aucune alerte", async () => {
    const t = testServer(app.db);
    await signupAndLogin(t);
    await new Promise((r) => setTimeout(r, 100));
    expect(t.email.sentEmails).toHaveLength(0);
    await t.server.close();
  });

  it.each([true, "refused"] as const)("panne de l'envoi de l'alerte (%s) : l'inscription réussit quand même, l'erreur est seulement écrite au journal", async (failure) => {
    const t = testServer(app.db, new Date(), { adminNotifyEmail: "nicolas@timbak.test", failSendEmail: failure });
    const email = uniqueEmail();
    const res = await post(t, "/auth/signup", { organizationName: "Garage Leo", displayName: "Leo", email });
    expect(res.statusCode).toBe(202);
    const code = (await t.waitForEmails(1)).at(-1)!.code;
    const login = await post(t, "/auth/login/verify", { email, code });
    expect(login.statusCode).toBe(200);
    await waitFor(() => t.logs.some((l) => l.includes("alerte d'inscription non envoyée")));
    const line = t.logs.find((l) => l.includes("alerte d'inscription non envoyée"))!;
    expect(line).not.toContain("Garage Leo");
    expect(line).not.toContain(email);
    await t.server.close();
  });
});
