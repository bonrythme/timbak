import { clientRequests, organizations, putWorkTime, requestDailyCounts, withOrgContext } from "@timbak/db";
import { appDb, ownerDb } from "@timbak/db/testing";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { signIssuedAt } from "../requests/link-token.js";
import { testServer } from "../test-support.js";

/* T4.1 étape 2 (ADR-045) — lien de demande public : sans compte, jeton en en-tête, au niveau de la page de dépôt. */
const app = appDb();
const owner = ownerDb();
afterAll(async () => {
  await app.close();
  await owner.close();
});

const LINK = { publicUrl: "https://api.exemple.fr", secret: Buffer.alloc(32, 9) };
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'";
// Mercredi 16/12/2026, 7 h à Paris.
const START = new Date("2026-12-16T06:00:00Z");
type T = ReturnType<typeof testServer>;
const ip = () => `10.7.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
const req = (t: T, method: "GET" | "POST" | "PUT", url: string, token: string, payload?: object) =>
  t.server.inject({ method, url, headers: { authorization: `Bearer ${token}` }, remoteAddress: ip(), ...(payload ? { payload } : {}) });

function server(o: { enqueue?: (job: { orgId: string; requestId: string }) => Promise<void> } = {}) {
  return testServer(app.db, new Date(START), { requestLink: LINK, ...(o.enqueue ? { requestEnqueue: o.enqueue } : {}) });
}

async function setup(t: T, o: { identity?: boolean; activate?: boolean } = {}) {
  const email = `demande-${crypto.randomUUID().slice(0, 8)}@exemple.fr`;
  const before = t.email.sent.length;
  const remoteAddress = ip();
  await t.server.inject({ method: "POST", url: "/auth/signup", remoteAddress, payload: { organizationName: "Nom provisoire", displayName: "Paul", email } });
  const code = (await t.waitForEmails(before + 1)).at(-1)!.code;
  const token = (await t.server.inject({ method: "POST", url: "/auth/login/verify", remoteAddress, payload: { email, code } })).json().token as string;
  const me = (await req(t, "GET", "/me", token)).json();
  const orgId = me.organization.id as string;
  const userId = me.user.id as string;
  if (o.identity !== false)
    await owner.db.update(organizations).set({ name: "CARRELAGE DU SUD", legalName: "CARRELAGE DU SUD", siret: "99900000100019" }).where(eq(organizations.id, orgId));
  await withOrgContext(app.db, { orgId, userId, role: "ADMIN" }, (tx) => putWorkTime(tx, { workDays: ["MON", "TUE", "WED", "THU", "FRI"], workHours: { start: "08:00", end: "17:00" } }, { userId, now: START }));
  const item = (label: string, unit: string, onRequestLink: boolean) =>
    req(t, "POST", "/catalog", token, { kind: "PRESTATION", label, reference: null, unit, unitPriceCents: 4_567, vatCategory: "NORMAL", purchasePriceCents: null, onRequestLink }).then((r) => r.json().id as string);
  const pose = await item("Pose de carrelage", "M2", true);
  const depannage = await item("Dépannage", "HEURE", true);
  const hidden = await item("Prestation cachée", "FORFAIT", false);
  let link = "";
  if (o.activate !== false) {
    const r = await req(t, "POST", "/requests/link/renew", token);
    expect(r.statusCode).toBe(201);
    link = (r.json().url as string).split("#")[1]!;
  }
  return { token, orgId, userId, pose, depannage, hidden, link };
}

const formulaire = (t: T, link: string | null, remoteAddress = ip()) =>
  t.server.inject({ method: "GET", url: "/demande/formulaire", remoteAddress, headers: link === null ? {} : { "x-demande-token": link } });
const envoi = (t: T, link: string, payload: object | string, remoteAddress = ip()) =>
  t.server.inject({ method: "POST", url: "/demande/envoi", remoteAddress, headers: { "x-demande-token": link, "content-type": "application/json" }, payload: typeof payload === "string" ? payload : JSON.stringify(payload) });

/** Ouvre le formulaire puis avance l'horloge de 10 s (un vrai client met plus de 3 s à remplir). */
async function opened(t: T, link: string) {
  const f = await formulaire(t, link);
  expect(f.statusCode).toBe(200);
  t.clock.now = new Date(t.clock.now.getTime() + 10_000);
  return f.json().issuedAt as string;
}
const base = (issuedAt: string, over: object = {}) => ({ name: "Mme Payet", phone: "06 12 34 56 78", when: "ASAP", items: [], trap: "", issuedAt, ...over });
const requestsOf = (orgId: string) => owner.db.select().from(clientRequests).where(eq(clientRequests.organizationId, orgId));

function expectPublicHeaders(r: { headers: Record<string, unknown> }) {
  expect(r.headers["x-robots-tag"]).toBe("noindex, nofollow");
  expect(r.headers["referrer-policy"]).toBe("no-referrer");
  expect(r.headers["cache-control"]).toBe("no-store");
  expect(r.headers["x-content-type-options"]).toBe("nosniff");
  expect(r.headers["content-security-policy"]).toBe(CSP);
}

describe("lien de demande (dirigeant)", () => {
  it("salarié refusé (403) ; identité incomplète → 412 ; activer, renouveler (l'ancien ne marche plus), couper", async () => {
    const t = server();
    const s = await setup(t, { identity: false, activate: false });
    const r = (await req(t, "POST", "/team/field-users", s.token, { displayName: "Léa" })).json() as { code: string };
    const field = (await t.server.inject({ method: "POST", url: "/auth/pair", payload: { code: r.code } })).json().token as string;
    for (const [m, u] of [["GET", "/requests/link"], ["POST", "/requests/link/renew"], ["POST", "/requests/link/revoke"]] as const) expect((await req(t, m, u, field)).statusCode, u).toBe(403);

    expect((await req(t, "GET", "/requests/link", s.token)).json()).toEqual({ available: true, active: false, url: null });
    const missing = await req(t, "POST", "/requests/link/renew", s.token);
    expect(missing.statusCode).toBe(412);
    expect(missing.json().error).toBe("IDENTITE_MANQUANTE");
    // Raison sociale seule (sans SIRET) : toujours refusé.
    await owner.db.update(organizations).set({ legalName: "CARRELAGE DU SUD" }).where(eq(organizations.id, s.orgId));
    expect((await req(t, "POST", "/requests/link/renew", s.token)).statusCode).toBe(412);
    await owner.db.update(organizations).set({ siret: "99900000100019" }).where(eq(organizations.id, s.orgId));

    const first = (await req(t, "POST", "/requests/link/renew", s.token)).json();
    expect(first.url).toMatch(/^https:\/\/api\.exemple\.fr\/demande#[A-Za-z0-9_-]{43}$/);
    expect((await req(t, "GET", "/requests/link", s.token)).json()).toEqual({ available: true, active: true, url: first.url });
    const oldToken = first.url.split("#")[1];
    expect((await formulaire(t, oldToken)).statusCode).toBe(200);

    const second = (await req(t, "POST", "/requests/link/renew", s.token)).json();
    expect(second.url).not.toBe(first.url);
    expect((await formulaire(t, oldToken)).statusCode).toBe(404);
    expect((await formulaire(t, second.url.split("#")[1])).statusCode).toBe(200);

    expect((await req(t, "POST", "/requests/link/revoke", s.token)).json()).toEqual({ available: true, active: false, url: null });
    expect((await formulaire(t, second.url.split("#")[1])).statusCode).toBe(404);
    expect((await req(t, "GET", "/requests/link", s.token)).json().url).toBeNull();
  });

  it("sans réglage du lien : indisponible, page publique introuvable", async () => {
    const t = testServer(app.db, new Date(START));
    const s = await setup(t, { activate: false });
    expect((await req(t, "GET", "/requests/link", s.token)).json()).toEqual({ available: false, active: false, url: null });
    expect((await req(t, "POST", "/requests/link/renew", s.token)).statusCode).toBe(409);
    expect((await t.server.inject({ method: "GET", url: "/demande" })).statusCode).toBe(404);
  });
});

describe("page publique du lien de demande", () => {
  it("page et fichiers : en-têtes stricts ; formulaire : raison sociale, libellés et unités cochés, jamais un prix", async () => {
    const t = server();
    const s = await setup(t);
    const page = await t.server.inject({ method: "GET", url: "/demande" });
    expect(page.statusCode).toBe(200);
    expect(page.headers["content-type"]).toBe("text/html; charset=utf-8");
    expectPublicHeaders(page);
    for (const asset of ["demande.js", "demande.css"]) {
      const a = await t.server.inject({ method: "GET", url: `/demande/assets/${asset}` });
      expect(a.statusCode).toBe(200);
      expectPublicHeaders(a);
    }
    expect((await t.server.inject({ method: "GET", url: "/demande/assets/autre.js" })).statusCode).toBe(404);

    const f = await formulaire(t, s.link);
    expectPublicHeaders(f);
    expect(Object.keys(f.json()).sort()).toEqual(["companyName", "info", "issuedAt", "items"]);
    expect(f.json().companyName).toBe("CARRELAGE DU SUD");
    expect(f.json().items).toEqual([
      { id: s.depannage, label: "Dépannage", unit: "heures" },
      { id: s.pose, label: "Pose de carrelage", unit: "m²" },
    ]);
    expect(f.json().info).toBe(
      "Vos coordonnées sont transmises à CARRELAGE DU SUD pour répondre à votre demande ; vos précisions peuvent être lues par un outil automatique hébergé en Europe et sont gardées 12 mois au plus sans suite.",
    );
    expect(f.body).not.toContain(s.hidden);
    expect(f.body).not.toContain("4567");
    expect(f.body).not.toContain("45,67");
    expect(f.body).not.toContain(s.orgId);
  });

  it("jeton absent, mal formé, inconnu, d'un lien coupé : 404 identique, avec les en-têtes", async () => {
    const t = server();
    const s = await setup(t);
    const other = await setup(t);
    await req(t, "POST", "/requests/link/revoke", other.token);
    const bodies = new Set<string>();
    for (const tok of [null, "court", "A".repeat(43), other.link]) {
      const r = await formulaire(t, tok);
      expect(r.statusCode).toBe(404);
      expectPublicHeaders(r);
      bodies.add(r.body);
      const e = await envoi(t, tok ?? "x", base("1.a.b"));
      expect(e.statusCode).toBe(404);
      expectPublicHeaders(e);
      bodies.add(e.body);
    }
    expect([...bodies]).toEqual(['{"error":"INTROUVABLE"}']);
    expect((await formulaire(t, s.link)).statusCode).toBe(200);
  });

  it("formulaire sans texte libre → demande prête tout de suite, aucune lecture par l'assistant ; un article non proposé n'est pas relié", async () => {
    const calls: string[] = [];
    const t = server({ enqueue: async (j) => void calls.push(j.requestId) });
    const s = await setup(t);
    const issuedAt = await opened(t, s.link);
    const r = await envoi(t, s.link, base(issuedAt, { email: "PAYET@Exemple.fr", items: [{ itemId: s.depannage, qty: "2" }] }));
    expect(r.statusCode).toBe(201);
    expectPublicHeaders(r);
    expect(r.json()).toEqual({ companyName: "CARRELAGE DU SUD" });
    const [row] = await requestsOf(s.orgId);
    expect(row).toMatchObject({ source: "LIEN", readingState: "LUE", light: "VERT", wanted: "", contactEmail: "payet@exemple.fr", contactConfirmed: false, wishedKind: "ASAP", wishedFrom: "2026-12-16", wishedTo: "2026-12-30" });
    expect(calls).toEqual([]);

    // Article caché (non proposé sur le lien) : gardé, mais non relié → à préciser.
    const issued2 = await opened(t, s.link);
    expect((await envoi(t, s.link, base(issued2, { items: [{ itemId: s.hidden, qty: "1" }] }))).statusCode).toBe(201);
    const rows = await requestsOf(s.orgId);
    expect(rows.find((x) => x.id !== row!.id)?.light).toBe("ROUGE");
    expect(calls).toEqual([]);
  });

  it("texte libre → à lire, lecture mise en file une fois ; file coupée → 201 quand même", async () => {
    const calls: string[] = [];
    const t = server({ enqueue: async (j) => void calls.push(j.requestId) });
    const s = await setup(t);
    const issuedAt = await opened(t, s.link);
    expect((await envoi(t, s.link, base(issuedAt, { details: "Salle de bain de 6 m², carrelage fourni", other: "Une plinthe" }))).statusCode).toBe(201);
    const [row] = await requestsOf(s.orgId);
    expect(row).toMatchObject({ readingState: "A_LIRE", light: null, wanted: "Salle de bain de 6 m², carrelage fourni\n\nAutre chose : Une plinthe" });
    expect(calls).toEqual([row!.id]);

    const t2 = server({ enqueue: async () => Promise.reject(new Error("file coupée")) });
    const s2 = await setup(t2);
    const i2 = await opened(t2, s2.link);
    expect((await envoi(t2, s2.link, base(i2, { details: "Une fuite" }))).statusCode).toBe(201);
    expect(await requestsOf(s2.orgId)).toHaveLength(1);
  });

  it("robots : champ piège, envoi en moins de 3 s, heure forgée → 201 sans rien écrire ; page trop ancienne ou d'un autre lien → 400 à recharger", async () => {
    const t = server();
    const s = await setup(t);
    const ok = { items: [{ itemId: s.pose, qty: "3" }] };
    const issuedAt = await opened(t, s.link);
    expect((await envoi(t, s.link, base(issuedAt, { ...ok, trap: "http://spam" }))).statusCode).toBe(201);
    const fresh = (await formulaire(t, s.link)).json().issuedAt as string;
    expect((await envoi(t, s.link, base(fresh, ok))).statusCode).toBe(201);
    const forged = signIssuedAt(Buffer.alloc(32, 1), "0".repeat(64), new Date(START.getTime() - 60_000));
    expect((await envoi(t, s.link, base(forged, ok))).statusCode).toBe(201);
    expect(await requestsOf(s.orgId)).toHaveLength(0);

    // Onglet laissé ouvert plus de 24 h : le client est prié de recharger.
    t.clock.now = new Date(t.clock.now.getTime() + 24 * 3_600_000);
    const old = await envoi(t, s.link, base(issuedAt, ok));
    expect(old.statusCode).toBe(400);
    expect(old.json().error).toBe("PAGE_A_RECHARGER");
    expectPublicHeaders(old);
    // Lien renouvelé pendant que la page était ouverte : nouvelle page à charger.
    const before = await opened(t, s.link);
    const renewed = ((await req(t, "POST", "/requests/link/renew", s.token)).json().url as string).split("#")[1]!;
    expect((await envoi(t, renewed, base(before, ok))).json().error).toBe("PAGE_A_RECHARGER");
    expect(await requestsOf(s.orgId)).toHaveLength(0);
  });

  it("données refusées : 400 avec en-têtes ; demande vide → DEMANDE_VIDE ; corps > 16 Ko → 413 calme", async () => {
    const t = server();
    const s = await setup(t);
    const issuedAt = await opened(t, s.link);
    const noContact = await envoi(t, s.link, { name: "X", when: "ASAP", items: [{ itemId: s.pose, qty: "1" }], trap: "", issuedAt });
    expect(noContact.statusCode).toBe(400);
    expectPublicHeaders(noContact);
    expect((await envoi(t, s.link, base(issuedAt))).json().error).toBe("DEMANDE_VIDE");
    expect((await envoi(t, s.link, "{pas du json")).statusCode).toBe(400);
    const big = await envoi(t, s.link, base(issuedAt, { details: "x".repeat(17_000) }));
    expect(big.statusCode).toBe(413);
    expect(big.json()).toEqual({ error: "TROP_GROS" });
    expectPublicHeaders(big);
    expect(await requestsOf(s.orgId)).toHaveLength(0);
  });

  it("limites : 120 lectures / min / adresse ; 5 envois / heure / adresse ; 50 envois / jour / lien", async () => {
    const t = server();
    const s = await setup(t);
    const reads: number[] = [];
    for (let i = 0; i < 121; i++) reads.push((await formulaire(t, s.link, "10.99.1.1")).statusCode);
    expect(reads.slice(0, 120).every((c) => c === 200)).toBe(true);
    expect(reads[120]).toBe(429);

    const issuedAt = await opened(t, s.link);
    const body = base(issuedAt, { items: [{ itemId: s.pose, qty: "1" }] });
    const sends: number[] = [];
    for (let i = 0; i < 6; i++) sends.push((await envoi(t, s.link, body, "10.99.2.2")).statusCode);
    expect(sends).toEqual([201, 201, 201, 201, 201, 429]);
    expect((await envoi(t, s.link, body, "10.99.2.2")).json().error).toBe("TROP_DE_DEMANDES");

    // Plafond du jour pour ce lien : compté en base (date du jour en France).
    await owner.db.update(requestDailyCounts).set({ linkCount: 50 }).where(eq(requestDailyCounts.organizationId, s.orgId));
    const over = await envoi(t, s.link, body);
    expect(over.statusCode).toBe(429);
    expectPublicHeaders(over);
    expect(await requestsOf(s.orgId)).toHaveLength(5);
  });

  it("jeton jamais dans les journaux : en-tête masqué, adresses piégées non journalisées", async () => {
    const t = server();
    const s = await setup(t);
    const issuedAt = await opened(t, s.link);
    await envoi(t, s.link, base(issuedAt, { items: [{ itemId: s.pose, qty: "1" }] }));
    await envoi(t, s.link, "{cassé");
    await t.server.inject({ method: "GET", url: `/demande?t=${s.link}` });
    await t.server.inject({ method: "GET", url: `/demande/${s.link}` });
    const logs = t.logs.join("");
    expect(logs.length).toBeGreaterThan(0);
    expect(logs).not.toContain(s.link);
    expect(logs).not.toContain('x-demande-token":"');
    expect(logs).not.toContain("Payet");
  });

  it("erreur interne sous /demande (base coupée) : 500 avec les en-têtes de la page (noindex, no-store, nosniff, CSP)", async () => {
    const broken = new Proxy(app.db, {
      get(t, k) {
        if (k === "transaction" || k === "execute" || k === "select") return () => Promise.reject(new Error("base coupée"));
        return Reflect.get(t, k);
      },
    });
    const t = testServer(broken, new Date(START), { requestLink: LINK });
    const r = await t.server.inject({ method: "GET", url: "/demande/formulaire", remoteAddress: ip(), headers: { "x-demande-token": "A".repeat(43) } });
    expect(r.statusCode).toBe(500);
    expect(r.headers).toMatchObject({ "x-robots-tag": "noindex, nofollow", "referrer-policy": "no-referrer", "cache-control": "no-store", "x-content-type-options": "nosniff", "content-security-policy": CSP });
  });
});
