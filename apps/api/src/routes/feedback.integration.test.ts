import { appDb } from "@timbak/db/testing";
import { afterAll, describe, expect, it } from "vitest";
import { testServer } from "../test-support.js";

/* « Faire un retour » des pilotes (18/12) : email à FEEDBACK_TO_EMAIL, contexte pris dans la session, rien en base. */
const app = appDb();
afterAll(async () => {
  await app.close();
});

type T = ReturnType<typeof testServer>;
const ip = () => `10.8.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
const post = (t: T, token: string | null, payload: object) =>
  t.server.inject({ method: "POST", url: "/feedback", remoteAddress: ip(), payload, ...(token ? { headers: { authorization: `Bearer ${token}` } } : {}) });
const body = { kind: "SOUCI", message: "La facture ne s'ouvre pas.", screen: "factures", appVersion: "0.1.0", platform: "Windows" };

async function signup(t: T) {
  const email = `retour-${crypto.randomUUID().slice(0, 8)}@exemple.fr`;
  const before = t.email.sent.length;
  const remoteAddress = ip();
  await t.server.inject({ method: "POST", url: "/auth/signup", remoteAddress, payload: { organizationName: "Menuiserie Paul", displayName: "Paul", email } });
  const code = (await t.waitForEmails(before + 1)).filter((m) => m.to === email).at(-1)!.code;
  const token = (await t.server.inject({ method: "POST", url: "/auth/login/verify", remoteAddress, payload: { email, code } })).json().token as string;
  const r = (await t.server.inject({ method: "POST", url: "/team/field-users", headers: { authorization: `Bearer ${token}` }, payload: { displayName: "Léa" } })).json() as { code: string };
  const field = (await t.server.inject({ method: "POST", url: "/auth/pair", payload: { code: r.code } })).json().token as string;
  return { email, token, field };
}

describe("POST /feedback", () => {
  it("envoie un email à l'adresse des retours avec le compte, l'entreprise et le contexte de l'écran", async () => {
    const t = testServer(app.db, new Date("2026-12-18T08:00:00Z"));
    const s = await signup(t);
    const r = await post(t, s.token, body);
    expect(r.statusCode).toBe(200);
    const mail = t.email.sentEmails.at(-1)!;
    expect(mail.to).toBe("retours@timbak.test");
    expect(mail.replyTo).toBe(s.email);
    expect(mail.subject).toBe("[Timbak pilote] Souci · Menuiserie Paul");
    expect(mail.text).toContain("La facture ne s'ouvre pas.");
    expect(mail.text).toContain(`Compte : Paul <${s.email}> (dirigeant)`);
    expect(mail.text).toContain("Écran : factures");
    expect(mail.text).toContain("Version : 0.1.0");
    expect(mail.text).toContain("Appareil : Windows");
  });

  it("refuse sans connexion", async () => {
    const t = testServer(app.db);
    expect((await post(t, null, body)).statusCode).toBe(401);
    expect(t.email.sentEmails).toHaveLength(0);
  });

  it("refuse un corps invalide ou qui prétend donner le compte", async () => {
    const t = testServer(app.db);
    const s = await signup(t);
    expect((await post(t, s.token, { ...body, message: "  " })).statusCode).toBe(400);
    expect((await post(t, s.token, { ...body, email: "faux@exemple.fr" })).statusCode).toBe(400);
    expect(t.email.sentEmails).toHaveLength(0);
  });

  it("503 quand FEEDBACK_TO_EMAIL n'est pas réglée, sans rien envoyer", async () => {
    const t = testServer(app.db, new Date(), { feedbackTo: null });
    const s = await signup(t);
    const r = await post(t, s.token, body);
    expect(r.statusCode).toBe(503);
    expect(r.json()).toEqual({ error: "RETOUR_INDISPONIBLE" });
    expect(t.email.sentEmails).toHaveLength(0);
  });

  it("anti-abus : 5 retours par heure pour un compte, puis 429 ; de nouveau permis une heure plus tard", async () => {
    const t = testServer(app.db, new Date("2026-12-18T08:00:00Z"));
    const s = await signup(t);
    for (let i = 0; i < 5; i++) expect((await post(t, s.token, body)).statusCode).toBe(200);
    const sixth = await post(t, s.token, body);
    expect(sixth.statusCode).toBe(429);
    expect(sixth.json()).toEqual({ error: "TROP_DE_RETOURS" });
    expect(t.email.sentEmails).toHaveLength(5);
    t.clock.now = new Date("2026-12-18T09:01:00Z");
    expect((await post(t, s.token, body)).statusCode).toBe(200);
  });

  it("anti-abus par entreprise : les salariés ne multiplient pas le quota (30 par jour)", async () => {
    const t = testServer(app.db, new Date("2026-12-18T08:00:00Z"));
    const s = await signup(t);
    const tokens = [s.token, s.field];
    for (let i = 0; i < 5; i++) {
      const r = (await t.server.inject({ method: "POST", url: "/team/field-users", headers: { authorization: `Bearer ${s.token}` }, payload: { displayName: `Salarié ${i}` } })).json() as { code: string };
      tokens.push((await t.server.inject({ method: "POST", url: "/auth/pair", payload: { code: r.code } })).json().token as string);
    }
    let ok = 0;
    for (const tk of tokens) for (let i = 0; i < 5; i++) if ((await post(t, tk, body)).statusCode === 200) ok++;
    expect(ok).toBe(30);
    expect(t.email.sentEmails).toHaveLength(30);
  });

  it("un salarié peut aussi envoyer un retour (nom de l'entreprise lu par la fonction dédiée)", async () => {
    const t = testServer(app.db);
    const s = await signup(t);
    const r = await post(t, s.field, { ...body, kind: "AMELIORATION", platform: "Android" });
    expect(r.statusCode).toBe(200);
    const mail = t.email.sentEmails.at(-1)!;
    expect(mail.text).toContain("Compte : Léa (salarié)");
    expect(mail.text).toContain("Entreprise : Menuiserie Paul");
    expect(mail.replyTo).toBeUndefined();
  });
});
