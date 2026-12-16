import { clientRequests, inboundEmails, requestDailyCounts } from "@timbak/db";
import { appDb, ownerDb } from "@timbak/db/testing";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { testServer } from "../test-support.js";

/* T4.1 PR 2b (ADR-045) — adresse de transfert : emails transférés par Brevo, jamais perdus, jamais d'un inconnu. */
const app = appDb();
const owner = ownerDb();
afterAll(async () => {
  await app.close();
  await owner.close();
});

const START = new Date("2026-12-16T06:00:00Z");
const TOKEN = "jeton-de-test-brevo-inbound-32-octets-au-moins";
const INBOUND = { domain: "recu.timbak.fr", addressKey: Buffer.alloc(32, 4), webhookToken: Buffer.from(TOKEN) };
type T = ReturnType<typeof testServer>;
const ip = () => `10.9.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
const req = (t: T, method: "GET" | "POST" | "PUT", url: string, token: string, payload?: object) =>
  t.server.inject({ method, url, headers: { authorization: `Bearer ${token}` }, remoteAddress: ip(), ...(payload ? { payload } : {}) });

function server(o: { queued?: string[]; db?: typeof app.db } = {}) {
  return testServer(o.db ?? app.db, new Date(START), { inbound: INBOUND, ...(o.queued ? { requestEnqueue: async (j: { requestId: string }) => void o.queued!.push(j.requestId) } : {}) });
}

async function signup(t: T) {
  const email = `Transfert-${crypto.randomUUID().slice(0, 8)}@Exemple.fr`;
  const before = t.email.sent.length;
  const remoteAddress = ip();
  await t.server.inject({ method: "POST", url: "/auth/signup", remoteAddress, payload: { organizationName: "Plomberie Hoarau", displayName: "Paul", email } });
  const code = (await t.waitForEmails(before + 1)).at(-1)!.code;
  const token = (await t.server.inject({ method: "POST", url: "/auth/login/verify", remoteAddress, payload: { email, code } })).json().token as string;
  const orgId = (await req(t, "GET", "/me", token)).json().organization.id as string;
  const r = (await req(t, "POST", "/team/field-users", token, { displayName: "Léa" })).json() as { code: string };
  const field = (await t.server.inject({ method: "POST", url: "/auth/pair", payload: { code: r.code } })).json().token as string;
  const address = (await req(t, "POST", "/requests/inbound/renew", token)).json().address as string;
  return { token, orgId, field, address, email: email.toLowerCase() };
}

let n = 0;
const item = (to: string, from: string, over: object = {}) => ({
  MessageId: `<msg-${++n}-${crypto.randomUUID()}@mail.exemple.fr>`,
  From: { Address: from, Name: "Paul" },
  To: [{ Address: to }],
  Recipients: [{ Address: to }],
  Subject: "Tr: Fuite sous l'évier",
  RawTextBody: "Bonjour, j'ai une fuite sous l'évier, pouvez-vous passer ? Mme Payet 06 12 34 56 78",
  RawHtmlBody: null,
  SpamScore: 0.5,
  Attachments: [{ Name: "photo.jpg" }],
  ...over,
});
const hook = (t: T, items: object[], auth: string | null = `Bearer ${TOKEN}`, raw?: string) =>
  t.server.inject({ method: "POST", url: "/webhooks/brevo/inbound", headers: { "content-type": "application/json", ...(auth ? { authorization: auth } : {}) }, payload: raw ?? JSON.stringify({ items }) });
const requestsOf = (orgId: string) => owner.db.select().from(clientRequests).where(eq(clientRequests.organizationId, orgId));
const emailsOf = (orgId: string) => owner.db.select().from(inboundEmails).where(eq(inboundEmails.organizationId, orgId));

describe("adresse de transfert : réglages du dirigeant", () => {
  it("adresse créée, réaffichée, nouvelle adresse coupe l'ancienne, coupée → aucune ; 3 adresses en minuscules ; salarié refusé", async () => {
    const t = server();
    const s = await signup(t);
    expect(s.address).toMatch(/^demandes-[a-z0-9]{20}@recu\.timbak\.fr$/);
    expect((await req(t, "GET", "/requests/inbound", s.token)).json()).toEqual({ available: true, address: s.address, senders: [] });
    const renewed = (await req(t, "POST", "/requests/inbound/renew", s.token)).json().address as string;
    expect(renewed).not.toBe(s.address);
    expect((await hook(t, [item(s.address, s.email)])).statusCode).toBe(200);
    expect(await requestsOf(s.orgId)).toHaveLength(0);
    const put = await req(t, "PUT", "/requests/inbound/senders", s.token, { senders: [" Secretariat@Exemple.FR ".trim(), "compta@exemple.fr"] });
    expect(put.json().senders).toEqual(["secretariat@exemple.fr", "compta@exemple.fr"]);
    expect((await req(t, "PUT", "/requests/inbound/senders", s.token, { senders: ["a@b.fr", "c@d.fr", "e@f.fr", "g@h.fr"] })).statusCode).toBe(400);
    expect((await req(t, "POST", "/requests/inbound/revoke", s.token)).json().address).toBeNull();
    for (const [m, u] of [["GET", "/requests/inbound"], ["POST", "/requests/inbound/renew"], ["POST", "/requests/inbound/revoke"], ["PUT", "/requests/inbound/senders"]] as const)
      expect((await req(t, m, u, s.field, { senders: [] })).statusCode, u).toBe(403);
  });

  it("sans réglage serveur : indisponible, nouvelle adresse refusée (409), appel de Brevo refusé (401)", async () => {
    const t = testServer(app.db, new Date(START));
    const email = `sans-${crypto.randomUUID().slice(0, 8)}@exemple.fr`;
    const before = t.email.sent.length;
    await t.server.inject({ method: "POST", url: "/auth/signup", remoteAddress: ip(), payload: { organizationName: "X", displayName: "X", email } });
    const code = (await t.waitForEmails(before + 1)).at(-1)!.code;
    const token = (await t.server.inject({ method: "POST", url: "/auth/login/verify", remoteAddress: ip(), payload: { email, code } })).json().token as string;
    expect((await req(t, "GET", "/requests/inbound", token)).json()).toMatchObject({ available: false, address: null });
    expect((await req(t, "POST", "/requests/inbound/renew", token)).statusCode).toBe(409);
    expect((await hook(t, [])).statusCode).toBe(401);
  });
});

describe("appel de Brevo", () => {
  it("jeton faux ou absent → 401 sans lire le corps ; jeton en Basic (identifiants dans l'adresse) accepté", async () => {
    const t = server();
    const s = await signup(t);
    expect((await hook(t, [item(s.address, s.email)], null)).statusCode).toBe(401);
    expect((await hook(t, [item(s.address, s.email)], "Bearer faux")).statusCode).toBe(401);
    expect((await hook(t, [], null, "{ pas du json")).statusCode).toBe(401);
    expect(await requestsOf(s.orgId)).toHaveLength(0);
    const basic = `Basic ${Buffer.from(`brevo:${TOKEN}`).toString("base64")}`;
    expect((await hook(t, [item(s.address, s.email)], basic)).statusCode).toBe(200);
    expect(await requestsOf(s.orgId)).toHaveLength(1);
  });

  it("email d'un dirigeant → demande « à lire » (source email, contact vide, pièces jointes comptées) et mise en file ; même MessageId deux fois → une demande", async () => {
    const queued: string[] = [];
    const t = server({ queued });
    const s = await signup(t);
    const one = item(s.address.toUpperCase(), ` ${s.email.toUpperCase()} `);
    expect((await hook(t, [one])).statusCode).toBe(200);
    expect((await hook(t, [one])).statusCode).toBe(200);
    const rows = await requestsOf(s.orgId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ source: "EMAIL", readingState: "A_LIRE", contactEmail: null, contactConfirmed: false, attachmentsCount: 1 });
    expect(rows[0]!.wanted).toBe("Objet : Tr: Fuite sous l'évier\n\nBonjour, j'ai une fuite sous l'évier, pouvez-vous passer ? Mme Payet 06 12 34 56 78");
    expect(queued).toEqual([rows[0]!.id]);
    const emails = await emailsOf(s.orgId);
    expect(emails).toHaveLength(1);
    expect(emails[0]!.requestId).toBe(rows[0]!.id);
    // Le dirigeant le voit dans sa liste ; une autre entreprise non.
    expect(((await req(t, "GET", "/requests", s.token)).json() as unknown[]).length).toBe(1);
    const other = await signup(t);
    expect(((await req(t, "GET", "/requests", other.token)).json() as unknown[]).length).toBe(0);
  });

  it("expéditeur inconnu, adresse coupée ou inconnue → 200, rien écrit ; adresse ajoutée acceptée", async () => {
    const t = server();
    const s = await signup(t);
    expect((await hook(t, [item(s.address, "inconnu@exemple.fr")])).statusCode).toBe(200);
    expect((await hook(t, [item("demandes-abcdefghijkmnpqrstuv@recu.timbak.fr", s.email)])).statusCode).toBe(200);
    expect((await hook(t, [item("contact@recu.timbak.fr", s.email)])).statusCode).toBe(200);
    expect(await emailsOf(s.orgId)).toHaveLength(0);
    await req(t, "PUT", "/requests/inbound/senders", s.token, { senders: ["Secretariat@exemple.fr"] });
    expect((await hook(t, [item(s.address, "secretariat@EXEMPLE.fr")])).statusCode).toBe(200);
    expect(await requestsOf(s.orgId)).toHaveLength(1);
    await req(t, "POST", "/requests/inbound/revoke", s.token);
    expect((await hook(t, [item(s.address, s.email)])).statusCode).toBe(200);
    expect(await requestsOf(s.orgId)).toHaveLength(1);
  });

  it("spam (note ≥ 5) → « probablement indésirable », aucune lecture ; 31e email du jour → écarté, réessai d'un email déjà reçu non compté", async () => {
    const queued: string[] = [];
    const t = server({ queued });
    const s = await signup(t);
    expect((await hook(t, [item(s.address, s.email, { SpamScore: undefined, Spam: { Score: 6.1 } })])).statusCode).toBe(200);
    expect((await requestsOf(s.orgId))[0]).toMatchObject({ readingState: "INDESIRABLE" });
    expect(queued).toEqual([]);
    const first = item(s.address, s.email);
    expect((await hook(t, [first])).statusCode).toBe(200);
    for (let i = 0; i < 28; i++) await hook(t, [item(s.address, s.email)]);
    // 30 emails comptés : le réessai du premier ne compte pas, le 31e est écarté.
    await hook(t, [first]);
    expect((await hook(t, [item(s.address, s.email)])).statusCode).toBe(200);
    expect(await requestsOf(s.orgId)).toHaveLength(30);
    expect(await emailsOf(s.orgId)).toHaveLength(30);
    const [c] = await owner.db.select().from(requestDailyCounts).where(eq(requestDailyCounts.organizationId, s.orgId));
    expect(c?.emailCount).toBe(30);
  });

  it("email de 300 Ko → demande créée, brut réduit ; HTML seul → texte ; JSON cassé ou trop gros → 200 sans rien écrire", async () => {
    const t = server();
    const s = await signup(t);
    const big = "Bonjour. " + "x".repeat(300_000);
    expect((await hook(t, [item(s.address, s.email, { RawTextBody: big, RawHtmlBody: `<p>${big}</p>` })])).statusCode).toBe(200);
    const [e] = await emailsOf(s.orgId);
    expect((e!.raw as { text: string; html: string | null }).text).toHaveLength(20_000);
    expect((e!.raw as { html: string | null }).html).toBeNull();
    expect((await requestsOf(s.orgId))[0]!.wanted.length).toBeLessThanOrEqual(20_000);
    expect((await hook(t, [item(s.address, s.email, { RawTextBody: null, RawHtmlBody: "<p>Bonjour,<br>une fuite</p><script>x</script>" })])).statusCode).toBe(200);
    expect((await requestsOf(s.orgId)).map((r) => r.wanted)).toContain("Objet : Tr: Fuite sous l'évier\n\nBonjour,\nune fuite");
    expect((await hook(t, [], `Bearer ${TOKEN}`, "{ pas du json")).statusCode).toBe(200);
    expect((await hook(t, [], `Bearer ${TOKEN}`, JSON.stringify({ items: [], pad: "y".repeat(11 * 1024 * 1024) }))).statusCode).toBe(200);
    expect(await requestsOf(s.orgId)).toHaveLength(2);
  });

  it("base en panne pendant l'appel → 429 (Brevo réessaie), puis l'email arrive une seule fois", async () => {
    const t0 = server();
    const s = await signup(t0);
    const broken = new Proxy(app.db, {
      get(target, k) {
        if (k === "transaction" || k === "execute") return () => Promise.reject(new Error("base coupée"));
        return Reflect.get(target, k);
      },
    });
    const one = item(s.address, s.email);
    expect((await hook(server({ db: broken }), [one])).statusCode).toBe(429);
    expect(await requestsOf(s.orgId)).toHaveLength(0);
    expect((await hook(t0, [one])).statusCode).toBe(200);
    expect(await requestsOf(s.orgId)).toHaveLength(1);
  });
});

describe("relecture Fable : aucun email valide perdu", () => {
  it("émoji coupé à la limite, caractère NUL, HTML qui gonfle, note de spam démesurée → demande créée (200), jamais 429", async () => {
    const t = server();
    const s = await signup(t);
    const emoji = "😀";
    const cases = [
      item(s.address, s.email, { RawTextBody: `${"a".repeat(19_999)}${emoji}fin` }),
      item(s.address, s.email, { Subject: `${"b".repeat(499)}${emoji}`, RawTextBody: "Bonjour\u0000 le NUL" }),
      item(s.address, s.email, { RawTextBody: null, RawHtmlBody: `<p>${"\u0001\"".repeat(60_000)}${emoji}</p>` }),
      item(s.address, s.email, { SpamScore: 1e300 }),
    ];
    for (const c of cases) expect((await hook(t, [c])).statusCode).toBe(200);
    const rows = await requestsOf(s.orgId);
    expect(rows).toHaveLength(4);
    expect(rows.some((r) => r.wanted.includes("\u0000"))).toBe(false);
  });

  it("lot de 2 emails dont le premier est refusé par la base pour son contenu → le second arrive quand même, 200", async () => {
    const t = server();
    const s = await signup(t);
    // Identifiant trop long pour la colonne (cas de contenu refusé) puis email normal.
    const bad = item(s.address, s.email, { MessageId: `<${"x".repeat(5_000)}>` });
    const good = item(s.address, s.email);
    expect((await hook(t, [bad, good])).statusCode).toBe(200);
    expect((await requestsOf(s.orgId)).length).toBeGreaterThanOrEqual(1);
  });

  it("texte brut fait d'espaces avec un HTML → le HTML est lu et gardé", async () => {
    const t = server();
    const s = await signup(t);
    expect((await hook(t, [item(s.address, s.email, { RawTextBody: " \n ", RawHtmlBody: "<p>Carrelage de la terrasse</p>" })])).statusCode).toBe(200);
    const [r] = await requestsOf(s.orgId);
    expect(r!.wanted).toContain("Carrelage de la terrasse");
    const [e] = await emailsOf(s.orgId);
    expect((e!.raw as { html: string | null }).html).toContain("Carrelage");
  });
});
