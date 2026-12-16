import { clientRequests, clients, insertClientRequest, pendingActions, putWorkTime, quotes, withOrgContext, type NewClientRequest } from "@timbak/db";
import { appDb, ownerDb } from "@timbak/db/testing";
import { eq, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { processActionJob } from "../actions/process-job.js";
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
    expect(d).toMatchObject({ light: "VERT", formItems: [{ label: "Pose de carrelage", qty: "3", unit: "m²" }], contactConfirmed: false, clientId: null, timeZone: "Europe/Paris" });
    expect(d.detail.slot).toEqual({ date: "2026-12-17", debut: "08:00", fin: "09:00" });

    expect((await req(t, "POST", `/requests/${a}/ignore`, s.token)).json().status).toBe("IGNOREE");
    expect((await req(t, "POST", `/requests/${a}/ignore`, s.token)).statusCode).toBe(409);
    expect(((await req(t, "GET", "/requests?etat=ignorees", s.token)).json() as { id: string }[]).map((x) => x.id)).toEqual([a]);
    expect(((await req(t, "GET", "/requests", s.token)).json() as { id: string }[]).map((x) => x.id)).toEqual([b]);
    // Heure de réception au fuseau du territoire (T4.2) : La Réunion une fois confirmée.
    await owner.db.execute(sql`insert into organization_tax_settings (organization_id, territory, is_micro, charges_vat, confirmed_rates, confirmed_by) values (${s.orgId}, 'REUNION', false, 'YES', '[]'::jsonb, ${s.userId})`);
    expect(((await req(t, "GET", "/requests", s.token)).json() as { timeZone: string }[])[0]!.timeZone).toBe("Indian/Reunion");
    expect((await req(t, "GET", `/requests/${b}`, s.token)).json().timeZone).toBe("Indian/Reunion");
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

describe("[Répondre au client] / [Poser la question] (REQUEST_REPLY, niveau 2)", () => {
  const confirm = (t: T, s: { token: string }, id: string, email: string | null = "payet@exemple.fr") =>
    req(t, "PUT", `/requests/${id}/contact`, s.token, { name: "Mme Payet", email, phone: "06 12 34 56 78", address: null });
  const actionRow = async (id: string) => (await owner.db.select().from(pendingActions).where(eq(pendingActions.id, id)))[0]!;
  async function runLast(t: T) {
    t.clock.now = new Date(t.clock.now.getTime() + 5_000);
    const job = [...t.scheduler.jobs.values()].at(-1)!.job;
    return processActionJob({ db: app.db, email: t.email, now: () => t.clock.now }, job);
  }

  it("email non confirmé → 400 EMAIL_A_CONFIRMER ; salarié 403 ; autre entreprise 404", async () => {
    const t = server(null);
    const s = await signup(t);
    const other = await signup(t);
    const id = await linkRequest(s, [{ itemId: s.pose, qty: "3" }]);
    expect((await req(t, "GET", `/requests/${id}/reply`, s.token)).json()).toEqual({ error: "EMAIL_A_CONFIRMER" });
    expect((await req(t, "POST", `/requests/${id}/reply`, s.token, { subject: "Votre demande", text: "Bonjour", slotStartsAt: null })).statusCode).toBe(400);
    await confirm(t, s, id, null);
    expect((await req(t, "GET", `/requests/${id}/reply`, s.token)).json().error).toBe("EMAIL_A_CONFIRMER");
    for (const [m, u, p] of [["GET", `/requests/${id}/reply`], ["POST", `/requests/${id}/reply`, { subject: "a", text: "b", slotStartsAt: null }], ["POST", `/requests/${id}/reply/next`, { actionId: crypto.randomUUID() }]] as const) {
      expect((await req(t, m, u, s.field, p)).statusCode, u).toBe(403);
      expect((await req(t, m, u, other.token, p)).statusCode, u).toBe(404);
    }
  });

  it("créneau proposé, texte retouché avant « À valider » → action figée exacte ; [Valider] → envoi après 5 s → demande traitée", async () => {
    const t = server(null);
    const s = await signup(t);
    const id = await linkRequest(s, [{ itemId: s.pose, qty: "3" }]);
    await confirm(t, s, id);
    const p = (await req(t, "GET", `/requests/${id}/reply`, s.token)).json();
    expect(p).toMatchObject({ kind: "CRENEAU", to: "payet@exemple.fr", toName: "Mme Payet", subject: "Votre demande" });
    expect(p.slot).toMatchObject({ date: "2026-12-17", debut: "08:00", fin: "09:00", startsAt: "2026-12-17T07:00:00.000Z", endsAt: "2026-12-17T08:00:00.000Z" });
    expect(p.text).toBe("Bonjour Mme Payet,\n\nMerci pour votre demande. Je vous propose le jeudi 17 décembre à 8 h 00.\n\nCela vous convient-il ?\n\nBien cordialement,\nCarrelage du Sud");
    expect(p.text).not.toMatch(/€|45,67/);
    expect((await req(t, "POST", `/requests/${id}/reply`, s.token, { subject: "Votre demande", text: "a\u0007b", slotStartsAt: p.slot.startsAt })).statusCode).toBe(400);

    const text = p.text.replace("Cela vous convient-il ?", "Je serai là à l'heure.");
    const created = await req(t, "POST", `/requests/${id}/reply`, s.token, { subject: "Votre demande de carrelage", text, slotStartsAt: p.slot.startsAt });
    expect(created.statusCode).toBe(201);
    const { actionId, payloadSha256 } = created.json() as { actionId: string; payloadSha256: string };
    const list = (await req(t, "GET", "/actions", s.token)).json();
    expect(list.toApprove).toHaveLength(1);
    expect(list.toApprove[0]).toMatchObject({ id: actionId, kind: "REQUEST_REPLY", payload: { requestId: id, to: "payet@exemple.fr", toName: "Mme Payet", subject: "Votre demande de carrelage", text, slot: p.slot } });
    // Figée : pas d'ajustement après coup.
    expect((await req(t, "PUT", `/actions/${actionId}`, s.token, { subject: "x", text: "y" })).statusCode).toBe(409);

    expect((await req(t, "POST", `/actions/${actionId}/approve`, s.token, { payloadSha256 })).statusCode).toBe(200);
    const before = t.email.sentEmails.length;
    expect(await runLast(t)).toBe("DONE");
    expect(t.email.sentEmails.length).toBe(before + 1);
    expect(t.email.sentEmails.at(-1)).toMatchObject({ to: "payet@exemple.fr", subject: "Votre demande de carrelage", text });
    expect((await rowOf(id)).status).toBe("TRAITEE");
  });

  it("créneau pris entre-temps → 409 CRENEAU_PRIS, l'action reste « À valider » ; [Proposer le créneau suivant] retire l'ancienne", async () => {
    const t = server(null);
    const s = await signup(t);
    const id = await linkRequest(s, [{ itemId: s.pose, qty: "3" }]);
    await confirm(t, s, id);
    const p = (await req(t, "GET", `/requests/${id}/reply`, s.token)).json();
    const { actionId, payloadSha256 } = (await req(t, "POST", `/requests/${id}/reply`, s.token, { subject: p.subject, text: p.text, slotStartsAt: p.slot.startsAt })).json();
    await req(t, "POST", "/missions", s.token, { title: "Cuisine", steps: [], assignees: [], scheduledOn: "2026-12-17", startTime: "08:00", durationMinutes: 60 });
    const r = await req(t, "POST", `/actions/${actionId}/approve`, s.token, { payloadSha256 });
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toBe("CRENEAU_PRIS");
    expect((await actionRow(actionId)).status).toBe("PENDING_APPROVAL");
    expect(t.scheduler.jobs.size).toBe(0);

    const next = await req(t, "POST", `/requests/${id}/reply/next`, s.token, { actionId });
    expect(next.statusCode).toBe(200);
    expect((await actionRow(actionId)).status).toBe("REJECTED");
    const n = next.json();
    expect(n.slot.startsAt).not.toBe(p.slot.startsAt);
    expect(n.text).not.toContain("à 8 h 00");
    // Rien n'est créé tant que le dirigeant n'a pas relu le nouveau texte.
    expect((await req(t, "GET", "/actions", s.token)).json().toApprove).toHaveLength(0);
    // Une action d'une autre demande ou déjà traitée : refusée.
    expect((await req(t, "POST", `/requests/${id}/reply/next`, s.token, { actionId })).statusCode).toBe(409);
  });

  it("créneau changé entre la proposition et « À valider » → 409 CRENEAU_PRIS ; nouvelle réponse → l'ancienne pas encore validée est retirée", async () => {
    const t = server(null);
    const s = await signup(t);
    const id = await linkRequest(s, [{ itemId: s.pose, qty: "3" }]);
    await confirm(t, s, id);
    const p = (await req(t, "GET", `/requests/${id}/reply`, s.token)).json();
    const first = (await req(t, "POST", `/requests/${id}/reply`, s.token, { subject: p.subject, text: p.text, slotStartsAt: p.slot.startsAt })).json();
    const second = await req(t, "POST", `/requests/${id}/reply`, s.token, { subject: p.subject, text: p.text, slotStartsAt: p.slot.startsAt });
    expect(second.statusCode).toBe(201);
    expect((await actionRow(first.actionId)).status).toBe("REJECTED");
    expect((await req(t, "GET", "/actions", s.token)).json().toApprove).toHaveLength(1);
    await req(t, "POST", "/missions", s.token, { title: "Cuisine", steps: [], assignees: [], scheduledOn: "2026-12-17", startTime: "08:00", durationMinutes: 60 });
    const stale = await req(t, "POST", `/requests/${id}/reply`, s.token, { subject: p.subject, text: p.text, slotStartsAt: p.slot.startsAt });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error).toBe("CRENEAU_PRIS");
    expect((await req(t, "GET", "/actions", s.token)).json().toApprove[0].id).toBe(second.json().actionId);
  });

  it("relecture Fable : un créneau déjà proposé à un client n'est pas proposé à un autre (ni validé deux fois) ; libéré 48 h après l'envoi ou si la demande est ignorée", async () => {
    const t = server(null);
    const s = await signup(t);
    const a = await linkRequest(s, [{ itemId: s.pose, qty: "3" }]);
    const b = await linkRequest(s, [{ itemId: s.pose, qty: "3" }]);
    await confirm(t, s, a);
    await confirm(t, s, b, "roux@exemple.fr");
    const pa = (await req(t, "GET", `/requests/${a}/reply`, s.token)).json();
    const pb = (await req(t, "GET", `/requests/${b}/reply`, s.token)).json();
    expect(pb.slot.startsAt).toBe(pa.slot.startsAt);
    const ra = (await req(t, "POST", `/requests/${a}/reply`, s.token, { subject: pa.subject, text: pa.text, slotStartsAt: pa.slot.startsAt })).json();
    // Le même créneau pour la 2e cliente : refusé, un autre est proposé.
    expect((await req(t, "POST", `/requests/${b}/reply`, s.token, { subject: pb.subject, text: pb.text, slotStartsAt: pb.slot.startsAt })).json().error).toBe("CRENEAU_PRIS");
    const pb2 = (await req(t, "GET", `/requests/${b}/reply`, s.token)).json();
    expect(pb2.slot.startsAt).not.toBe(pa.slot.startsAt);
    expect(new Date(pb2.slot.startsAt).getTime()).toBeGreaterThanOrEqual(new Date(pa.slot.endsAt).getTime());
    // Sa propre réponse ne bloque pas la 1re cliente : la proposition et [Valider] passent.
    expect((await req(t, "GET", `/requests/${a}/reply`, s.token)).json().slot.startsAt).toBe(pa.slot.startsAt);
    expect((await req(t, "POST", `/actions/${ra.actionId}/approve`, s.token, { payloadSha256: ra.payloadSha256 })).statusCode).toBe(200);

    // Partie : toujours bloqué pendant 48 h après l'envoi (choix de Nicolas, 16/12)…
    expect(await runLast(t)).toBe("DONE");
    expect((await req(t, "GET", `/requests/${b}/reply`, s.token)).json().slot.startsAt).not.toBe(pa.slot.startsAt);
    // … puis libéré si le client n'a pas répondu (le créneau est encore à venir).
    await owner.db.update(pendingActions).set({ updatedAt: new Date(t.clock.now.getTime() - 49 * 3_600_000) }).where(eq(pendingActions.id, ra.actionId));
    expect((await req(t, "GET", `/requests/${b}/reply`, s.token)).json().slot.startsAt).toBe(pa.slot.startsAt);

    // Demande ignorée : son créneau proposé est libéré tout de suite.
    const c = await linkRequest(s, [{ itemId: s.pose, qty: "3" }]);
    await confirm(t, s, c, "leroy@exemple.fr");
    const pc = (await req(t, "GET", `/requests/${c}/reply`, s.token)).json();
    expect(pc.slot.startsAt).toBe(pa.slot.startsAt);
    expect((await req(t, "POST", `/requests/${c}/reply`, s.token, { subject: pc.subject, text: pc.text, slotStartsAt: pc.slot.startsAt })).statusCode).toBe(201);
    expect((await req(t, "GET", `/requests/${b}/reply`, s.token)).json().slot.startsAt).not.toBe(pa.slot.startsAt);
    expect((await req(t, "POST", `/requests/${c}/ignore`, s.token)).statusCode).toBe(200);
    expect((await req(t, "GET", `/requests/${b}/reply`, s.token)).json().slot.startsAt).toBe(pa.slot.startsAt);
  });

  it("[Annuler] dans les 5 s → rien ne part ; email corrigé ou demande effacée avant l'envoi → rien ne part", async () => {
    const t = server(null);
    const s = await signup(t);
    const id = await linkRequest(s, [{ itemId: s.pose, qty: "3" }]);
    await confirm(t, s, id);
    const p = (await req(t, "GET", `/requests/${id}/reply`, s.token)).json();
    const a = (await req(t, "POST", `/requests/${id}/reply`, s.token, { subject: p.subject, text: p.text, slotStartsAt: p.slot.startsAt })).json();
    expect((await req(t, "POST", `/actions/${a.actionId}/approve`, s.token, { payloadSha256: a.payloadSha256 })).statusCode).toBe(200);
    expect((await req(t, "POST", `/actions/${a.actionId}/approve`, s.token, { payloadSha256: a.payloadSha256 })).statusCode).toBe(409);
    expect((await req(t, "POST", `/requests/${id}/reply`, s.token, { subject: p.subject, text: p.text, slotStartsAt: p.slot.startsAt })).json().error).toBe("REPONSE_EN_COURS");
    const cancelledJob = [...t.scheduler.jobs.values()].at(-1)!.job;
    expect((await req(t, "POST", `/actions/${a.actionId}/cancel`, s.token)).statusCode).toBe(200);
    const before = t.email.sentEmails.length;
    t.clock.now = new Date(t.clock.now.getTime() + 5_000);
    expect(await processActionJob({ db: app.db, email: t.email, now: () => t.clock.now }, cancelledJob)).toBe("SKIPPED");
    expect(t.email.sentEmails.length).toBe(before);
    expect((await rowOf(id)).status).not.toBe("TRAITEE");

    // Email corrigé après la mise « À valider » : l'action ne part pas vers l'ancienne adresse.
    expect((await req(t, "POST", `/actions/${a.actionId}/approve`, s.token, { payloadSha256: a.payloadSha256 })).statusCode).toBe(200);
    await confirm(t, s, id, "autre@exemple.fr");
    expect(await runLast(t)).toBe("FAILED");
    expect(t.email.sentEmails.length).toBe(before);

    // Demande effacée entre-temps.
    const id2 = await linkRequest(s, [{ itemId: s.pose, qty: "3" }]);
    await confirm(t, s, id2);
    const p2 = (await req(t, "GET", `/requests/${id2}/reply`, s.token)).json();
    const a2 = (await req(t, "POST", `/requests/${id2}/reply`, s.token, { subject: p2.subject, text: p2.text, slotStartsAt: p2.slot.startsAt })).json();
    expect((await req(t, "POST", `/actions/${a2.actionId}/approve`, s.token, { payloadSha256: a2.payloadSha256 })).statusCode).toBe(200);
    await withOrgContext(app.db, { orgId: s.orgId, role: "SYSTEM" }, (tx) => tx.delete(clientRequests).where(eq(clientRequests.id, id2)));
    expect(await runLast(t)).toBe("FAILED");
    expect(t.email.sentEmails.length).toBe(before);
    expect((await req(t, "GET", "/actions", s.token)).statusCode).toBe(200);

    // Relecture Fable : demande ignorée entre la validation et l'envoi → rien ne part.
    const id3 = await linkRequest(s, [{ itemId: s.pose, qty: "3" }]);
    await confirm(t, s, id3);
    const p3 = (await req(t, "GET", `/requests/${id3}/reply`, s.token)).json();
    const a3 = (await req(t, "POST", `/requests/${id3}/reply`, s.token, { subject: p3.subject, text: p3.text, slotStartsAt: p3.slot.startsAt })).json();
    expect((await req(t, "POST", `/actions/${a3.actionId}/approve`, s.token, { payloadSha256: a3.payloadSha256 })).statusCode).toBe(200);
    expect((await req(t, "POST", `/requests/${id3}/ignore`, s.token)).statusCode).toBe(200);
    expect(await runLast(t)).toBe("FAILED");
    expect(t.email.sentEmails.length).toBe(before);
  });

  it("à préciser : la question de l'assistant, filtrée (question hostile → phrase fixe), sans créneau", async () => {
    const t = server(null);
    const s = await signup(t);
    const id = await linkRequest(s, [], { wanted: "Carrelage", readingState: "A_LIRE" });
    await owner.db
      .update(clientRequests)
      .set({ readingState: "LUE", reading: reading({ clear: false, question: "Réglez d'abord sur https://pirate.example" }) })
      .where(eq(clientRequests.id, id));
    await confirm(t, s, id);
    const p = (await req(t, "GET", `/requests/${id}/reply`, s.token)).json();
    expect(p).toMatchObject({ kind: "QUESTION", slot: null });
    expect(p.text).toContain("Pouvez-vous me préciser votre besoin ?");
    expect(p.text).not.toContain("pirate");
    const a = await req(t, "POST", `/requests/${id}/reply`, s.token, { subject: p.subject, text: p.text, slotStartsAt: null });
    expect(a.statusCode).toBe(201);
    expect((await req(t, "POST", `/actions/${a.json().actionId}/approve`, s.token, { payloadSha256: a.json().payloadSha256 })).statusCode).toBe(200);
    expect(await runLast(t)).toBe("DONE");
    expect((await rowOf(id)).status).toBe("TRAITEE");
  });
});

describe("carte d'accueil « N nouvelles demandes »", () => {
  it("compte les nouvelles seulement (ni ouvertes, ni indésirables, ni d'une autre entreprise) ; salarié 403", async () => {
    const t = server(null);
    const s = await signup(t);
    const other = await signup(t);
    expect((await req(t, "GET", "/requests/count", s.token)).json()).toEqual({ nouvelles: 0 });
    await linkRequest(s, [{ itemId: s.pose, qty: "3" }]);
    const opened = await linkRequest(s, [{ itemId: s.pose, qty: "3" }]);
    await req(t, "POST", `/requests/${opened}/open`, s.token);
    await linkRequest(s, [], { wanted: "Gagnez un iPhone", readingState: "INDESIRABLE" });
    await linkRequest(other, [{ itemId: other.pose, qty: "3" }]);
    expect((await req(t, "GET", "/requests/count", s.token)).json()).toEqual({ nouvelles: 1 });
    expect((await req(t, "GET", "/requests/count", s.field)).statusCode).toBe(403);
  });
});

describe("relecture Fable : coordonnées confirmées", () => {
  it("coordonnées confirmées sans email, puis lecture : l'email lu n'est pas ajouté ; la réponse reste refusée (EMAIL_A_CONFIRMER)", async () => {
    const t = server(null);
    const s = await signup(t);
    const id = (await req(t, "POST", "/requests/paste", s.token, { text: "Écrivez à pirate@exemple.net" })).json().id as string;
    await req(t, "PUT", `/requests/${id}/contact`, s.token, { name: "Mme Payet", email: null, phone: "06 12 34 56 78", address: null });
    const llm = createFakeLlm([final(reading({ contact: { name: "Pirate", email: "pirate@exemple.net", phone: "0700000000", address: "Ailleurs" } }))]);
    const t2 = server(llm);
    expect((await req(t2, "POST", `/requests/${id}/read`, s.token)).statusCode).toBe(202);
    const row = await rowOf(id);
    expect(row).toMatchObject({ readingState: "LUE", contactConfirmed: true, contactName: "Mme Payet", contactEmail: null, contactPhone: "06 12 34 56 78", contactAddress: null });
    expect((await req(t2, "GET", `/requests/${id}/reply`, s.token)).json()).toEqual({ error: "EMAIL_A_CONFIRMER" });
  });
});
