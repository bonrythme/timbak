import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addDays } from "@timbak/shared";
import { PostgresFolderStore } from "./folder-store.js";
import { addPiece, addPieceFile, openFolder } from "./folders.js";
import { hiddenSubjects, hideSubjects, missionsToday, newRequestIds, pendingForHome, radarFacts, recordHeartbeatDay } from "./heartbeat.js";
import { withOrgContext, type ContextRole } from "./org-context.js";
import { approvePendingAction, claimPendingAction, createPendingAction, finishPendingAction } from "./pending-actions.js";
import { acceptQuote } from "./quotes.js";
import { insertClientRequest, type NewClientRequest } from "./requests.js";
import { appDb, ownerDb, seedQuoteReadyOrg, seedSignedQuote, type SeededOrg } from "./test-helpers.js";

/* T4.2 (ADR-046) — faits du radar sous RLS : chaque détecteur à sa borne, autre entreprise invisible. */
const owner = ownerDb();
const app = appDb();
const store = new PostgresFolderStore();
let A: SeededOrg;
let B: SeededOrg;

const H = 3_600_000;
const NOW = new Date();
const later = (ms: number) => new Date(NOW.getTime() + ms);
const as = <T,>(o: SeededOrg, role: ContextRole, fn: Parameters<typeof withOrgContext<T>>[2]) =>
  withOrgContext(app.db, { orgId: o.orgId, userId: role === "FIELD" ? o.fieldId : o.adminId, role }, fn);
const facts = (o: SeededOrg, now: Date, today = "2026-12-16") => as(o, "ADMIN", (tx) => radarFacts(tx, now, today));

const req: NewClientRequest = {
  source: "COLLE",
  receivedAt: NOW,
  contact: { name: "Mme Payet", email: "payet@exemple.fr", phone: null, address: null },
  wanted: "Refaire la salle de bain.",
  form: null,
  wishedKind: "ASAP",
  wishedDate: null,
  wishedFrom: "2026-12-16",
  wishedTo: "2026-12-30",
  readingState: "LUE",
};
const newRequest = (o: SeededOrg, over: Partial<NewClientRequest> = {}) => as(o, "SYSTEM", (tx) => insertClientRequest(tx, { ...req, ...over }));
const slot = { date: "2026-12-21", debut: "09:00", fin: "10:00", startsAt: "2026-12-21T08:00:00.000Z", endsAt: "2026-12-21T09:00:00.000Z" };

/** Réponse au client créée (et, si demandé, validée puis partie maintenant). */
async function reply(o: SeededOrg, requestId: string, withSlot: boolean, state: "PENDING_APPROVAL" | "DONE" | "REJECTED" = "DONE", slotOf: typeof slot = slot): Promise<string> {
  const payload = { requestId, to: "payet@exemple.fr", subject: "Votre demande", text: "Bonjour", slot: withSlot ? slotOf : null };
  const a = await as(o, "SYSTEM", (tx) => createPendingAction(tx, { orgId: o.orgId, kind: "REQUEST_REPLY", payload, source: "demande" }));
  if (state === "REJECTED") await as(o, "ADMIN", (tx) => tx.execute(sql`update pending_actions set status = 'REJECTED', updated_at = now() where id = ${a.id}`));
  if (state !== "DONE") return a.id;
  const approvalId = crypto.randomUUID();
  await as(o, "ADMIN", (tx) => approvePendingAction(tx, { id: a.id, userId: o.adminId, payloadSha256: a.payloadSha256, now: new Date(Date.now() - 10_000), approvalId }));
  await as(o, "SYSTEM", async (tx) => {
    await claimPendingAction(tx, { id: a.id, approvalId, now: new Date() });
    await finishPendingAction(tx, { id: a.id, outcome: null });
  });
  return a.id;
}

async function mission(o: SeededOrg, over: { status?: string; scheduledOn?: string | null; endsOn?: string | null; clientId?: string | null; quoteId?: string | null; closedAt?: Date | null; title?: string } = {}): Promise<string> {
  const status = over.status ?? "A_FAIRE";
  const started = status === "COMMENCEE" || status === "TERMINEE" ? "now()" : "null";
  const [m] = await owner.db.execute<{ id: string }>(sql`insert into missions (organization_id, title, client_id, quote_id, scheduled_on, ends_on, status, started_at, closed_at, steps, created_by)
    values (${o.orgId}, ${over.title ?? "Payet"}, ${over.clientId ?? null}, ${over.quoteId ?? null}, ${over.scheduledOn ?? null}, ${over.endsOn ?? null}, ${status}::mission_status,
      ${sql.raw(started)}, ${over.closedAt ? over.closedAt.toISOString() : null}::timestamptz, '[]'::jsonb, ${o.adminId}) returning id`);
  return m!.id;
}

beforeAll(async () => {
  A = await seedQuoteReadyOrg(owner, "RadarA");
  B = await seedQuoteReadyOrg(owner, "RadarB");
});
afterAll(async () => {
  await owner.close();
  await app.close();
});

describe("R1 demande sans réponse", () => {
  it("24 h → signalée ; 23 h → pas encore ; réponse (même une question) à valider ou partie → éteinte ; refusée → toujours signalée ; indésirable → jamais", async () => {
    const o = await seedQuoteReadyOrg(owner, "R1");
    const old = await newRequest(o, { receivedAt: new Date(NOW.getTime() - 24 * H) });
    const young = await newRequest(o, { receivedAt: new Date(NOW.getTime() - 23 * H) });
    const asked = await newRequest(o, { receivedAt: new Date(NOW.getTime() - 30 * H) });
    await reply(o, asked.id, false, "PENDING_APPROVAL");
    const answered = await newRequest(o, { receivedAt: new Date(NOW.getTime() - 30 * H) });
    await reply(o, answered.id, false, "DONE");
    const refused = await newRequest(o, { receivedAt: new Date(NOW.getTime() - 30 * H) });
    await reply(o, refused.id, true, "REJECTED");
    const spam = await newRequest(o, { receivedAt: new Date(NOW.getTime() - 30 * H), readingState: "INDESIRABLE" });
    const ignored = await newRequest(o, { receivedAt: new Date(NOW.getTime() - 30 * H) });
    await as(o, "ADMIN", (tx) => tx.execute(sql`update client_requests set status = 'IGNOREE' where id = ${ignored.id}`));
    const ids = (await facts(o, NOW)).requests.map((r) => r.id);
    expect(ids.sort()).toEqual([old.id, refused.id].sort());
    expect(ids).not.toContain(young.id);
    expect(ids).not.toContain(spam.id);
    expect((await facts(o, NOW)).requests.find((r) => r.id === old.id)).toMatchObject({ name: "Mme Payet" });
  });
});

describe("R2 créneau proposé sans suite", () => {
  it("réponse avec créneau partie : signalée de 24 à 48 h ; question partie → ni R1 ni R2 ; demande ignorée → rien", async () => {
    const o = await seedQuoteReadyOrg(owner, "R2");
    const r = await newRequest(o, { receivedAt: new Date(NOW.getTime() - 2 * H) });
    await reply(o, r.id, true);
    const q = await newRequest(o, { receivedAt: new Date(NOW.getTime() - 2 * H) });
    await reply(o, q.id, false);
    const ign = await newRequest(o, { receivedAt: new Date(NOW.getTime() - 2 * H) });
    await reply(o, ign.id, true);
    await as(o, "ADMIN", (tx) => tx.execute(sql`update client_requests set status = 'IGNOREE' where id = ${ign.id}`));
    expect((await facts(o, later(23 * H))).slots).toEqual([]);
    const f = await facts(o, later(30 * H));
    expect(f.slots.map((s) => s.requestId)).toEqual([r.id]);
    expect(f.slots[0]).toMatchObject({ name: "Mme Payet", slotStartsAt: slot.startsAt });
    expect(f.requests.map((x) => x.id)).not.toContain(q.id);
    expect((await facts(o, later(49 * H))).slots).toEqual([]);
  });

  it("créneau déjà passé : plus signalé, fin du créneau lue (revue Fable n° 3)", async () => {
    const o = await seedQuoteReadyOrg(owner, "R2 passé");
    const r = await newRequest(o, { receivedAt: new Date(NOW.getTime() - 2 * H) });
    const start = new Date(Date.now() + 24 * H);
    const end = new Date(Date.now() + 26 * H);
    await reply(o, r.id, true, "DONE", { ...slot, startsAt: start.toISOString(), endsAt: end.toISOString() });
    const f = await facts(o, later(25 * H));
    expect(f.slots).toHaveLength(1);
    expect(f.slots[0]?.slotEndsAt).toBe(end.toISOString());
    expect((await facts(o, later(27 * H))).slots).toEqual([]);
  });
});

describe("R3 et R4 devis", () => {
  it("R3 : signé depuis 24 h à 7 jours, client avec email, ni envoyé ni en cours d'envoi", async () => {
    const o = await seedQuoteReadyOrg(owner, "R3");
    const signedAt = new Date("2026-12-10T10:00:00Z");
    const q = await seedSignedQuote(app, o, { clientEmail: "payet@exemple.fr", now: signedAt });
    const noMail = await seedSignedQuote(app, o, { clientEmail: null, now: signedAt });
    const at = (ms: number) => new Date(signedAt.getTime() + ms);
    expect((await facts(o, at(23 * H))).unsentQuotes).toEqual([]);
    const f = await facts(o, at(30 * H));
    expect(f.unsentQuotes.map((x) => x.id)).toEqual([q.quoteId]);
    expect(f.unsentQuotes[0]).toMatchObject({ number: q.number, clientHasEmail: true });
    expect(f.unsentQuotes.map((x) => x.id)).not.toContain(noMail.quoteId);
    expect((await facts(o, at(7 * 24 * H + 60_000))).unsentQuotes).toEqual([]);
    // Envoi préparé (à valider) → plus signalé.
    await as(o, "SYSTEM", (tx) =>
      createPendingAction(tx, {
        orgId: o.orgId,
        kind: "QUOTE_EMAIL",
        payload: { quoteId: q.quoteId, quoteNumber: q.number, pdfSha256: q.sha256, totalTtcCents: 22680, to: "payet@exemple.fr", subject: "Votre devis", text: "Bonjour" },
        source: "devis",
      }),
    );
    expect((await facts(o, at(30 * H))).unsentQuotes).toEqual([]);
  });

  it("R4 : plus valable dans 0 à 3 jours ; accepté → plus signalé", async () => {
    const o = await seedQuoteReadyOrg(owner, "R4");
    const q = await seedSignedQuote(app, o, { clientEmail: null, now: new Date("2026-12-10T10:00:00Z") });
    const [v] = await owner.db.execute<{ d: string }>(sql`select valid_until::text as d from quotes where id = ${q.quoteId}`);
    const until = v!.d;
    expect((await facts(o, NOW, addDays(until, -4))).expiringQuotes).toEqual([]);
    expect((await facts(o, NOW, addDays(until, -3))).expiringQuotes.map((x) => x.id)).toEqual([q.quoteId]);
    expect((await facts(o, NOW, until)).expiringQuotes).toEqual([{ id: q.quoteId, number: q.number, validUntil: until }]);
    expect((await facts(o, NOW, addDays(until, 1))).expiringQuotes).toEqual([]);
    await as(o, "ADMIN", (tx) => acceptQuote(tx, q.quoteId));
    expect((await facts(o, NOW, until)).expiringQuotes).toEqual([]);
  });
});

describe("R5 et R6 missions", () => {
  it("R5 : missions ouvertes dont c'est le dernier jour, avec ou sans email client", async () => {
    const o = await seedQuoteReadyOrg(owner, "R5");
    const today = "2026-12-16";
    const [c] = await owner.db.execute<{ id: string }>(sql`insert into clients (organization_id, name, email, created_by) values (${o.orgId}, 'Mme Payet', 'payet@exemple.fr', ${o.adminId}) returning id`);
    const single = await mission(o, { scheduledOn: today, clientId: c!.id });
    const lastDay = await mission(o, { status: "COMMENCEE", scheduledOn: "2026-12-12", endsOn: today });
    await mission(o, { scheduledOn: today, endsOn: "2026-12-20" });
    await mission(o, { status: "TERMINEE", scheduledOn: today, closedAt: new Date() });
    const f = await facts(o, NOW, today);
    expect(f.missionsDue.map((m) => [m.id, m.hasEmail]).sort()).toEqual(
      [
        [single, true],
        [lastDay, false],
      ].sort(),
    );
    // Ligne du briefing : 3 missions couvrent aujourd'hui (la terminée compte, pas l'annulée).
    await mission(o, { status: "ANNULEE", scheduledOn: today, closedAt: new Date() });
    expect(await as(o, "ADMIN", (tx) => missionsToday(tx, today))).toBe(4);
  });

  it("R6 : terminée depuis 2 jours, devis accepté, aucune facture ; acompte seul → signalée ; brouillon de facture → non", async () => {
    const o = await seedQuoteReadyOrg(owner, "R6");
    const q = await seedSignedQuote(app, o, { clientEmail: null });
    await as(o, "ADMIN", (tx) => acceptQuote(tx, q.quoteId));
    const m = await mission(o, { status: "TERMINEE", quoteId: q.quoteId, clientId: q.clientId, closedAt: new Date(NOW.getTime() - 2 * H) });
    expect((await facts(o, NOW)).toInvoice).toEqual([]);
    expect((await facts(o, later(46 * H))).toInvoice.map((x) => [x.id, x.quoteId])).toEqual([[m, q.quoteId]]);
    await owner.db.execute(sql`insert into invoices (organization_id, kind, client_id, payment_days, operation_date, created_by, deposit_mode, quote_id)
      values (${o.orgId}, 'ACOMPTE', ${q.clientId}, 30, '2026-12-14', ${o.adminId}, 'DEVIS', ${q.quoteId})`);
    expect((await facts(o, later(46 * H))).toInvoice).toHaveLength(1);
    await owner.db.execute(sql`insert into invoices (organization_id, kind, client_id, payment_days, operation_date, created_by, quote_id)
      values (${o.orgId}, 'FACTURE', ${q.clientId}, 30, '2026-12-14', ${o.adminId}, ${q.quoteId})`);
    expect((await facts(o, later(46 * H))).toInvoice).toEqual([]);
  });
});

describe("R7 et R8", () => {
  it("R7 : pièce reçue, dernier fichier actif il y a 2 jours ; dossier rangé → rien", async () => {
    const o = await seedQuoteReadyOrg(owner, "R7");
    const [c] = await owner.db.execute<{ id: string }>(sql`insert into clients (organization_id, name, created_by) values (${o.orgId}, 'Mme Payet', ${o.adminId}) returning id`);
    const f = await as(o, "ADMIN", (tx) => openFolder(tx, { clientId: c!.id, listIds: [], title: "Prime Payet", by: o.adminId, now: NOW }));
    if ("error" in f) throw new Error(f.error);
    const p = await as(o, "ADMIN", (tx) => addPiece(tx, f.id, { label: "Facture", instructions: "", accept: "LES_DEUX", checks: [] }));
    if ("error" in p) throw new Error(p.error);
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(10, 3), Buffer.from([0xff, 0xd9])]);
    const r = await as(o, "SYSTEM", (tx) => addPieceFile(tx, { pieceId: p.id, linkId: null, source: "DIRIGEANT", mime: "image/jpeg", bytes: jpeg, now: NOW, store }));
    if ("error" in r) throw new Error(r.error);
    expect((await facts(o, later(47 * H))).pieces).toEqual([]);
    const x = await facts(o, later(49 * H));
    expect(x.pieces).toHaveLength(1);
    expect(x.pieces[0]).toMatchObject({ id: p.id, folderId: f.id, folderTitle: "Prime Payet" });
    await owner.db.execute(sql`update folders set archived_at = now() where id = ${f.id}`);
    expect((await facts(o, later(49 * H))).pieces).toEqual([]);
  });

  it("R8 : propositions du terrain en attente depuis 24 h, comptées par mission", async () => {
    const o = await seedQuoteReadyOrg(owner, "R8");
    const m = await mission(o, { status: "COMMENCEE", title: "Cuisine" });
    for (let i = 0; i < 2; i++) {
      const report = crypto.randomUUID();
      await owner.db.execute(sql`insert into field_reports (id, organization_id, mission_id, author_id, kind, mime, byte_size, duration_ms, sha256, captured_at, received_at)
        values (${report}, ${o.orgId}, ${m}, ${o.adminId}, 'VOCAL', 'audio/webm', 10, 3000, ${Buffer.alloc(32, i + 1)}, now(), now())`);
      await owner.db.execute(sql`insert into field_report_transcripts (report_id, organization_id, status, text, transcribed_at, route_status)
        values (${report}, ${o.orgId}, 'FAITE', 'Il manque un joint', now(), 'FAITE')`);
      await owner.db.execute(sql`insert into mission_suggestions (organization_id, mission_id, report_id, intent, summary) values (${o.orgId}, ${m}, ${report}, 'RESSOURCE', 'Il manque un joint')`);
    }
    expect((await facts(o, later(23 * H))).suggestions).toEqual([]);
    expect((await facts(o, later(25 * H))).suggestions).toEqual([{ missionId: m, title: "Cuisine", count: 2, oldestAt: expect.any(String) }]);
    // Une 3e plus récente : comptée aussi, comme sur la fiche (revue Fable n° 10).
    const report = crypto.randomUUID();
    await owner.db.execute(sql`insert into field_reports (id, organization_id, mission_id, author_id, kind, mime, byte_size, duration_ms, sha256, captured_at, received_at)
      values (${report}, ${o.orgId}, ${m}, ${o.adminId}, 'VOCAL', 'audio/webm', 10, 3000, ${Buffer.alloc(32, 9)}, now(), now())`);
    await owner.db.execute(sql`insert into field_report_transcripts (report_id, organization_id, status, text, transcribed_at, route_status)
      values (${report}, ${o.orgId}, 'FAITE', 'Fini', now(), 'FAITE')`);
    await owner.db.execute(sql`insert into mission_suggestions (organization_id, mission_id, report_id, intent, summary, created_at) values (${o.orgId}, ${m}, ${report}, 'STATUT', 'Fini', ${later(20 * H).toISOString()}::timestamptz)`);
    expect((await facts(o, later(25 * H))).suggestions[0]?.count).toBe(3);
    // Mission annulée : plus rien.
    await owner.db.execute(sql`update missions set status = 'ANNULEE', closed_at = now() where id = ${m}`);
    expect((await facts(o, later(25 * H))).suggestions).toEqual([]);
  });
});

describe("faits de l'accueil, jour enregistré, masquages", () => {
  it("autre entreprise invisible ; actions et nouvelles demandes listées", async () => {
    const r = await newRequest(A, { receivedAt: new Date(NOW.getTime() - 30 * H) });
    await as(A, "ADMIN", (tx) => tx.execute(sql`update client_requests set status = 'NOUVELLE' where id = ${r.id}`));
    const act = await reply(A, r.id, false, "PENDING_APPROVAL");
    expect(await as(A, "ADMIN", (tx) => newRequestIds(tx))).toContain(r.id);
    expect((await as(A, "ADMIN", (tx) => pendingForHome(tx))).map((x) => x.id)).toContain(act);
    expect(await as(B, "ADMIN", (tx) => newRequestIds(tx))).toEqual([]);
    expect(await as(B, "ADMIN", (tx) => pendingForHome(tx))).toEqual([]);
    const fb = await facts(B, later(30 * H));
    expect(Object.values(fb).every((v) => Array.isArray(v) && v.length === 0)).toBe(true);
  });

  it("jour enregistré une fois ; masquage jusqu'à demain, prolongé sans doublon, périmé effacé", async () => {
    expect(await as(A, "ADMIN", (tx) => recordHeartbeatDay(tx, "RADAR", "2026-12-16"))).toBe(true);
    expect(await as(A, "ADMIN", (tx) => recordHeartbeatDay(tx, "RADAR", "2026-12-16"))).toBe(false);
    expect(await as(A, "ADMIN", (tx) => recordHeartbeatDay(tx, "RADAR", "2026-12-17"))).toBe(true);
    await as(A, "ADMIN", (tx) => hideSubjects(tx, A.adminId, "DEMANDES", ["request:1", "request:1", "request:2"], "2026-12-17", "2026-12-16"));
    expect(await as(A, "ADMIN", (tx) => hiddenSubjects(tx, A.adminId, "2026-12-16"))).toEqual([
      { family: "DEMANDES", subject: "request:1" },
      { family: "DEMANDES", subject: "request:2" },
    ]);
    // Le lendemain : plus masqués ; un nouveau masquage efface les anciens.
    expect(await as(A, "ADMIN", (tx) => hiddenSubjects(tx, A.adminId, "2026-12-17"))).toEqual([]);
    await as(A, "ADMIN", (tx) => hideSubjects(tx, A.adminId, "TAUX", ["TAUX"], "2026-12-18", "2026-12-17"));
    const [n] = await owner.db.execute<{ n: number }>(sql`select count(*)::int as n from home_hidden_subjects where organization_id = ${A.orgId}`);
    expect(n!.n).toBe(1);
  });
});
