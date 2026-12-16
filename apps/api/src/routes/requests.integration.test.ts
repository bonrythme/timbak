import { clientRequests, clients, insertClientRequest, putWorkTime, quotes, withOrgContext, type NewClientRequest } from "@timbak/db";
import { appDb, ownerDb } from "@timbak/db/testing";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { createFakeLlm, type Llm } from "../providers/llm.js";
import { evaluateRequest } from "../requests/evaluate.js";
import { runRequestReading } from "../requests/read-job.js";
import { testServer } from "../test-support.js";

/* T4.1 étape 2 (ADR-045) — demandes entrantes, côté dirigeant. */
const app = appDb();
const owner = ownerDb();
afterAll(async () => {
  await app.close();
  await owner.close();
});

// Mercredi 16/12/2026, 7 h à Paris.
const START = new Date("2026-12-16T06:00:00Z");
type T = ReturnType<typeof testServer>;
const ip = () => `10.8.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
const req = (t: T, method: "GET" | "POST" | "PUT", url: string, token: string, payload?: object) =>
  t.server.inject({ method, url, headers: { authorization: `Bearer ${token}` }, remoteAddress: ip(), ...(payload ? { payload } : {}) });
const final = (value: object) => ({ step: { kind: "final", final: value } });
const reading = (over: object = {}) => ({ lines: [], wished: null, clear: true, question: null, contact: { name: null, email: null, phone: null, address: null }, ...over });

/** Serveur dont la file lit tout de suite (et attend la fin), avec l'assistant donné. */
function server(llm: Llm | null) {
  const t: T = testServer(app.db, new Date(START), {
    ...(llm ? { requestEnqueue: async (job: { orgId: string; requestId: string; manual?: boolean }) => void (await runRequestReading({ db: app.db, now: () => t.clock.now, llm }, job)) } : {}),
  });
  return t;
}

export async function signup(t: T) {
  const email = `demandes-${crypto.randomUUID().slice(0, 8)}@exemple.fr`;
  const before = t.email.sent.length;
  const remoteAddress = ip();
  await t.server.inject({ method: "POST", url: "/auth/signup", remoteAddress, payload: { organizationName: "Carrelage du Sud", displayName: "Paul", email } });
  const code = (await t.waitForEmails(before + 1)).at(-1)!.code;
  const token = (await t.server.inject({ method: "POST", url: "/auth/login/verify", remoteAddress, payload: { email, code } })).json().token as string;
  const me = (await req(t, "GET", "/me", token)).json();
  const orgId = me.organization.id as string;
  const userId = me.user.id as string;
  await withOrgContext(app.db, { orgId, userId, role: "ADMIN" }, (tx) => putWorkTime(tx, { workDays: ["MON", "TUE", "WED", "THU", "FRI"], workHours: { start: "08:00", end: "17:00" } }, { userId, now: START }));
  const pose = (await req(t, "POST", "/catalog", token, { kind: "PRESTATION", label: "Pose de carrelage", reference: null, unit: "M2", unitPriceCents: 4_567, vatCategory: "NORMAL", purchasePriceCents: null, onRequestLink: true })).json().id as string;
  const r = (await req(t, "POST", "/team/field-users", token, { displayName: "Léa" })).json() as { code: string };
  const field = (await t.server.inject({ method: "POST", url: "/auth/pair", payload: { code: r.code } })).json().token as string;
  return { token, orgId, userId, pose, field };
}
const rowOf = async (id: string) => (await owner.db.select().from(clientRequests).where(eq(clientRequests.id, id)))[0]!;

describe("« Coller un email » et lecture au clic", () => {
  it("texte collé → demande lue par l'assistant, couleur posée ; salarié refusé", async () => {
    const t = server(null);
    const s0 = await signup(t);
    const llm = createFakeLlm([final(reading({ lines: [{ itemId: s0.pose, label: "Pose de carrelage", qty: "12" }] }))]);
    const t2 = server(llm);
    const s = { ...s0 };
    const r = await req(t2, "POST", "/requests/paste", s.token, { text: "Bonjour,\r\nil me faudrait 12 m² de carrelage posé." });
    expect(r.statusCode).toBe(201);
    const row = await rowOf(r.json().id);
    expect(row).toMatchObject({ source: "COLLE", readingState: "LUE", light: "VERT", wanted: "Bonjour,\nil me faudrait 12 m² de carrelage posé." });
    expect(llm.calls).toHaveLength(1);
    for (const [m, u, p] of [["POST", "/requests/paste", { text: "x" }], ["POST", `/requests/${row.id}/read`]] as const) expect((await req(t2, m, u, s.field, p)).statusCode, u).toBe(403);
    expect((await req(t2, "POST", "/requests/paste", s.token, { text: "   " })).statusCode).toBe(400);
    expect((await req(t2, "POST", "/requests/paste", s.token, { text: "x".repeat(20_001) })).statusCode).toBe(400);
  });

  it("[Lire avec l'assistant] : seulement sur une demande à lire vous-même ; déjà lue → 409 ; autre entreprise → 404", async () => {
    const llm = createFakeLlm([{ fakeFailure: "INDISPONIBLE" }, { fakeFailure: "INDISPONIBLE" }, { fakeFailure: "INDISPONIBLE" }, final(reading())]);
    const t = server(llm);
    const s = await signup(t);
    const other = await signup(t);
    const id = (await req(t, "POST", "/requests/paste", s.token, { text: "Une fuite" })).json().id as string;
    expect((await rowOf(id)).readingState).toBe("A_LIRE");
    // Deux nouveaux essais après les délais, puis « à lire vous-même ».
    t.clock.now = new Date(START.getTime() + 6 * 60_000);
    expect((await req(t, "POST", `/requests/${id}/read`, s.token)).json().error).toBe("LECTURE_EN_COURS");
    await runRequestReading({ db: app.db, now: () => t.clock.now, llm }, { orgId: s.orgId, requestId: id });
    t.clock.now = new Date(START.getTime() + 3_600_000);
    await runRequestReading({ db: app.db, now: () => t.clock.now, llm }, { orgId: s.orgId, requestId: id });
    expect((await rowOf(id)).readingState).toBe("A_LIRE_VOUS_MEME");
    expect((await req(t, "POST", `/requests/${id}/read`, other.token)).statusCode).toBe(404);
    const r = await req(t, "POST", `/requests/${id}/read`, s.token);
    expect(r.statusCode).toBe(202);
    expect((await rowOf(id)).readingState).toBe("LUE");
    expect((await req(t, "POST", `/requests/${id}/read`, s.token)).json().error).toBe("DEJA_LUE");
  });

  it("sans assistant : texte collé gardé « à lire vous-même », lecture au clic indisponible", async () => {
    const t = server(null);
    const s = await signup(t);
    const id = (await req(t, "POST", "/requests/paste", s.token, { text: "Une fuite" })).json().id as string;
    expect((await rowOf(id)).readingState).toBe("A_LIRE_VOUS_MEME");
    expect((await req(t, "POST", `/requests/${id}/read`, s.token)).json().error).toBe("ASSISTANT_INDISPONIBLE");
  });
});

const linkRequest = (s: { orgId: string; userId: string }, items: { itemId: string; qty: string }[], over: Partial<NewClientRequest> = {}) =>
  withOrgContext(app.db, { orgId: s.orgId, userId: s.userId, role: "ADMIN" }, (tx) =>
    insertClientRequest(tx, {
      source: "LIEN",
      receivedAt: START,
      contact: { name: "Mme Payet", email: "payet@exemple.fr", phone: "06 12 34 56 78", address: "1 chemin des Goyaviers 97410 Saint-Pierre" },
      wanted: "",
      form: { items, other: null },
      wishedKind: "ASAP",
      wishedDate: null,
      wishedFrom: "2026-12-16",
      wishedTo: "2026-12-30",
      readingState: "LUE",
      ...over,
    }).then(async (r) => {
      // Comme à l'arrivée par le lien : couleur posée tout de suite quand il n'y a rien à lire.
      await evaluateRequest(tx, r.id, START);
      return r.id;
    }),
  );
const clientsOf = (orgId: string) => owner.db.select().from(clients).where(eq(clients.organizationId, orgId));

describe("écran « Demandes » : routes du dirigeant", () => {
  it("salarié refusé partout (403) ; demande d'une autre entreprise → 404", async () => {
    const t = server(null);
    const s = await signup(t);
    const other = await signup(t);
    const id = await linkRequest(other, [{ itemId: other.pose, qty: "3" }]);
    const routes = [["GET", "/requests"], ["GET", `/requests/${id}`], ["POST", `/requests/${id}/open`], ["POST", `/requests/${id}/ignore`], ["POST", `/requests/${id}/reopen`], ["PUT", `/requests/${id}/contact`, { name: "X", email: null, phone: null, address: null }], ["POST", `/requests/${id}/client`], ["POST", `/requests/${id}/quote`]] as const;
    for (const [m, u, p] of routes) expect((await req(t, m, u, s.field, p)).statusCode, `${m} ${u}`).toBe(403);
    for (const [m, u, p] of routes.slice(1)) expect((await req(t, m, u, s.token, p)).statusCode, `${m} ${u}`).toBe(404);
    expect((await req(t, "GET", "/requests", s.token)).json()).toEqual([]);
  });

  it("liste (nouvelles d'abord), fiche recalculée, cycle ouvrir → ignorer → rouvrir", async () => {
    const t = server(null);
    const s = await signup(t);
    const a = await linkRequest(s, [{ itemId: s.pose, qty: "3" }], { receivedAt: new Date(START.getTime() - 3_600_000) });
    const b = await linkRequest(s, [{ itemId: s.pose, qty: "5" }], { wanted: "Salle de bain", readingState: "A_LIRE" });
    expect((await req(t, "POST", `/requests/${b}/open`, s.token)).json().status).toBe("A_TRAITER");
    const list = (await req(t, "GET", "/requests", s.token)).json() as { id: string; status: string; summary: string; light: string | null }[];
    expect(list.map((x) => x.id)).toEqual([a, b]);
    expect(list[0]).toMatchObject({ status: "NOUVELLE", summary: "Pose de carrelage" });
    expect(list[1]).toMatchObject({ summary: "Salle de bain", light: null });

    const d = (await req(t, "GET", `/requests/${a}`, s.token)).json();
    expect(d).toMatchObject({ light: "VERT", formItems: [{ label: "Pose de carrelage", qty: "3", unit: "m²" }], contactConfirmed: false, clientId: null });
    expect(d.detail.slot).toEqual({ date: "2026-12-17", debut: "08:00", fin: "09:00" });

    expect((await req(t, "POST", `/requests/${a}/ignore`, s.token)).json().status).toBe("IGNOREE");
    expect((await req(t, "POST", `/requests/${a}/ignore`, s.token)).statusCode).toBe(409);
    expect(((await req(t, "GET", "/requests?etat=ignorees", s.token)).json() as { id: string }[]).map((x) => x.id)).toEqual([a]);
    expect(((await req(t, "GET", "/requests", s.token)).json() as { id: string }[]).map((x) => x.id)).toEqual([b]);
    expect((await req(t, "POST", `/requests/${a}/reopen`, s.token)).json().status).toBe("A_TRAITER");
    expect((await req(t, "GET", "/requests?etat=autre", s.token)).statusCode).toBe(400);
  });

  it("[Préparer le devis] : prix du catalogue, créneau en heure locale dans la note ; deux clics → un seul devis ; sans coordonnées confirmées → sans client", async () => {
    const t = server(null);
    const s = await signup(t);
    const id = await linkRequest(s, [{ itemId: s.pose, qty: "3" }]);
    const both = await Promise.all([1, 2].map(() => req(t, "POST", `/requests/${id}/quote`, s.token)));
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 201]);
    const quoteId = both[0]!.json().quoteId as string;
    expect(both[1]!.json().quoteId).toBe(quoteId);
    const q = (await req(t, "GET", `/quotes/${quoteId}`, s.token)).json();
    expect(q.client).toBeNull();
    expect(q.note).toBe("Créneau possible : jeudi 17 décembre, de 8 h 00 à 9 h 00.");
    expect(q.lines.map((l: { label: string; qtyMilli: number; unitPriceCents: number }) => [l.label, l.qtyMilli, l.unitPriceCents])).toEqual([["Pose de carrelage", 3_000, 4_567]]);
    expect(await clientsOf(s.orgId)).toHaveLength(0);
    expect((await req(t, "GET", `/requests/${id}`, s.token)).json()).toMatchObject({ status: "TRAITEE", quoteId });
  });

  it("coordonnées confirmées par le dirigeant → client créé au devis ; client existant reconnu ; « Créer le client » refusé sans confirmation", async () => {
    const t = server(null);
    const s = await signup(t);
    const id = await linkRequest(s, [{ itemId: s.pose, qty: "2" }]);
    expect((await req(t, "POST", `/requests/${id}/client`, s.token)).json().error).toBe("COORDONNEES_A_CONFIRMER");
    const put = await req(t, "PUT", `/requests/${id}/contact`, s.token, { name: "Mme Payet", email: "Payet@Exemple.fr", phone: "06 12 34 56 78", address: "1 chemin des Goyaviers 97410 Saint-Pierre" });
    expect(put.json()).toMatchObject({ contactConfirmed: true, contact: { email: "payet@exemple.fr" } });
    const c = await req(t, "POST", `/requests/${id}/client`, s.token);
    expect(c.statusCode).toBe(201);
    const [client] = await clientsOf(s.orgId);
    expect(client).toMatchObject({ name: "Mme Payet", email: "payet@exemple.fr", addressLine1: "1 chemin des Goyaviers", postalCode: "97410", city: "Saint-Pierre" });
    expect(c.json()).toMatchObject({ clientId: client!.id, clientName: "Mme Payet" });
    // Une nouvelle demande du même téléphone : client reconnu, aucun doublon.
    const id2 = await linkRequest(s, [{ itemId: s.pose, qty: "1" }], { contact: { name: "M. Autre", email: null, phone: "+33 6 12 34 56 78", address: null } });
    const q = (await req(t, "POST", `/requests/${id2}/quote`, s.token)).json();
    expect((await req(t, "GET", `/quotes/${q.quoteId}`, s.token)).json().client.id).toBe(client!.id);
    expect(await clientsOf(s.orgId)).toHaveLength(1);
  });

  it("à préciser ou à lire vous-même → devis quand même (lignes reconnues seulement, jamais de prix inventé) ; lecture en cours → 409 A_LIRE", async () => {
    const t = server(null);
    const s = await signup(t);
    // Une ligne reliée (3 m²) et une ligne inconnue : le devis reprend la ligne reliée seulement.
    const vague = await linkRequest(s, [{ itemId: s.pose, qty: "3" }, { itemId: crypto.randomUUID(), qty: "1" }]);
    const r1 = await req(t, "POST", `/requests/${vague}/quote`, s.token);
    expect(r1.statusCode).toBe(201);
    const q1 = (await req(t, "GET", `/quotes/${r1.json().quoteId}`, s.token)).json();
    expect(q1.lines.map((l: { label: string; qtyMilli: number; unitPriceCents: number }) => [l.label, l.qtyMilli, l.unitPriceCents])).toEqual([["Pose de carrelage", 3_000, 4_567]]);
    expect(q1.note).toBeNull();
    // « À lire vous-même » : devis vide, à remplir par le dirigeant.
    const self = await linkRequest(s, [], { wanted: "Une fuite sous l'évier", readingState: "A_LIRE_VOUS_MEME" });
    const r2 = await req(t, "POST", `/requests/${self}/quote`, s.token);
    expect(r2.statusCode).toBe(201);
    expect((await req(t, "GET", `/quotes/${r2.json().quoteId}`, s.token)).json().lines).toEqual([]);
    // Lecture pas encore faite : on attend l'assistant (quelques secondes), aucun devis.
    const toRead = await linkRequest(s, [], { wanted: "Une fuite", readingState: "A_LIRE" });
    expect((await req(t, "POST", `/requests/${toRead}/quote`, s.token)).json().error).toBe("A_LIRE");
    expect(await owner.db.select().from(quotes).where(eq(quotes.organizationId, s.orgId))).toHaveLength(2);
  });

  it("client reconnu sur des coordonnées saisies par un inconnu : corrigées par le dirigeant → plus relié au mauvais client", async () => {
    const t = server(null);
    const s = await signup(t);
    const x = (await req(t, "POST", "/clients", s.token, { name: "Client X", email: "payet@exemple.fr", phone: null, addressLine1: null, addressLine2: null, postalCode: null, city: null })).json().id as string;
    const id = await linkRequest(s, [{ itemId: s.pose, qty: "3" }]);
    expect((await req(t, "GET", `/requests/${id}`, s.token)).json()).toMatchObject({ clientId: x, clientName: "Client X" });
    const d = (await req(t, "PUT", `/requests/${id}/contact`, s.token, { name: "Y Hoarau", email: "hoarau@exemple.fr", phone: "06 99 99 99 99", address: null })).json();
    expect(d).toMatchObject({ clientId: null, clientName: null, contactConfirmed: true });
    const q = (await req(t, "POST", `/requests/${id}/quote`, s.token)).json();
    const quote = (await req(t, "GET", `/quotes/${q.quoteId}`, s.token)).json();
    expect(quote.client?.name).toBe("Y Hoarau");
  });

  it("client reconnu même au-delà des 500 premiers clients", async () => {
    const t = server(null);
    const s = await signup(t);
    await owner.db.insert(clients).values(Array.from({ length: 520 }, (_, i) => ({ organizationId: s.orgId, name: `A${String(i).padStart(4, "0")}`, createdBy: s.userId })));
    const z = (await req(t, "POST", "/clients", s.token, { name: "Zoé Payet", email: null, phone: "+33 6 12 34 56 78", addressLine1: null, addressLine2: null, postalCode: null, city: null })).json().id as string;
    const id = await linkRequest(s, [{ itemId: s.pose, qty: "3" }]);
    expect((await req(t, "GET", `/requests/${id}`, s.token)).json()).toMatchObject({ clientId: z });
  });
});
