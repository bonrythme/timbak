import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withOrgContext, type OrgContext } from "./org-context.js";
import { createPendingAction } from "./pending-actions.js";
import { bumpDailyCount, claimReading, finishReading, insertClientRequest, purgeRequests, type NewClientRequest } from "./requests.js";
import { appDb, ownerDb, seedOrg, type SeededOrg } from "./test-helpers.js";

/*
 * T4.1 étape 2 (ADR-045) — verrous de la migration 0030 : demandes, lien public, adresse de transfert, emails reçus et
 * compteurs, dirigeant et tâches de fond seulement, isolés par entreprise ; effacements sous SYSTEM ; 3 adresses
 * autorisées au plus ; lecture prise une seule fois ; fonctions SECURITY DEFINER minimales.
 */
const owner = ownerDb();
const app = appDb();
let A: SeededOrg;
let B: SeededOrg;

type Role = "ADMIN" | "FIELD" | "SYSTEM";
const ctx = (o: SeededOrg, role: Role): OrgContext => ({ orgId: o.orgId, userId: role === "FIELD" ? o.fieldId : o.adminId, role });
const rows = (o: SeededOrg, role: Role, q: ReturnType<typeof sql>) => withOrgContext(app.db, ctx(o, role), async (tx) => [...(await tx.execute<Record<string, unknown>>(q))]);
const as = <T,>(o: SeededOrg, role: Role, fn: Parameters<typeof withOrgContext<T>>[2]) => withOrgContext(app.db, ctx(o, role), fn);
const hash = (t: string) => createHash("sha256").update(t).digest("hex");
const sealed = Buffer.alloc(64, 7);

const base: NewClientRequest = {
  source: "COLLE",
  receivedAt: new Date("2026-12-16T06:00:00Z"),
  contact: { name: "Mme Payet", email: null, phone: "+262692000000", address: null },
  wanted: "Bonjour, il faudrait refaire la salle de bain.",
  form: null,
  wishedKind: "ASAP",
  wishedDate: null,
  wishedFrom: "2026-12-16",
  wishedTo: "2026-12-30",
  readingState: "A_LIRE",
};
const newRequest = (o: SeededOrg, over: Partial<NewClientRequest> = {}, role: Role = "SYSTEM") => as(o, role, (tx) => insertClientRequest(tx, { ...base, ...over }));

beforeAll(async () => {
  A = await seedOrg(owner, "DemA");
  B = await seedOrg(owner, "DemB");
});
afterAll(async () => {
  await owner.close();
  await app.close();
});

const TABLES = ["request_links", "client_requests", "request_daily_counts", "inbound_addresses", "inbound_senders", "inbound_emails"];

describe("demandes (migration 0030)", () => {
  it("une entreprise ne lit ni n'écrit les demandes de l'autre ; le salarié ne voit rien et n'écrit rien", async () => {
    const { id } = await newRequest(A);
    await rows(A, "ADMIN", sql`insert into request_links (organization_id, token_sha256) values (${A.orgId}, ${hash("l-" + A.orgId)})`);
    await rows(A, "SYSTEM", sql`insert into request_daily_counts (organization_id, day, link_count) values (${A.orgId}, '2026-12-16', 1)`);
    await rows(A, "ADMIN", sql`insert into inbound_addresses (organization_id, token_sha256, sealed) values (${A.orgId}, ${hash("i-" + A.orgId)}, ${sealed})`);
    await rows(A, "ADMIN", sql`insert into inbound_senders (organization_id, email) values (${A.orgId}, 'bureau@exemple.fr')`);
    await rows(A, "SYSTEM", sql`insert into inbound_emails (organization_id, message_id, raw, request_id) values (${A.orgId}, '<m1@x>', '{}'::jsonb, ${id})`);
    for (const t of TABLES) {
      expect({ t, n: (await rows(A, "ADMIN", sql`select 1 from ${sql.identifier(t)}`)).length > 0 }).toEqual({ t, n: true });
      expect({ t, n: (await rows(A, "SYSTEM", sql`select 1 from ${sql.identifier(t)}`)).length > 0 }).toEqual({ t, n: true });
      expect({ t, n: (await rows(B, "ADMIN", sql`select 1 from ${sql.identifier(t)}`)).length }).toEqual({ t, n: 0 });
      expect({ t, n: (await rows(A, "FIELD", sql`select 1 from ${sql.identifier(t)}`)).length }).toEqual({ t, n: 0 });
    }
    await expect(newRequest(A, {}, "FIELD")).rejects.toThrow();
    await expect(rows(B, "ADMIN", sql`insert into client_requests (organization_id, source, wished_from, wished_to, reading_state) values (${A.orgId}, 'COLLE', '2026-12-16', '2026-12-16', 'A_LIRE')`)).rejects.toThrow();
    await expect(rows(B, "SYSTEM", sql`insert into inbound_emails (organization_id, message_id, request_id) values (${B.orgId}, '<m2@x>', ${id})`)).rejects.toThrow();
    expect(await rows(B, "ADMIN", sql`update client_requests set status = 'IGNOREE' where id = ${id} returning 1`)).toHaveLength(0);
    expect(await rows(A, "FIELD", sql`update client_requests set status = 'IGNOREE' where id = ${id} returning 1`)).toHaveLength(0);
    // Ce qu'a écrit le client, sa source et sa date ne changent jamais.
    await expect(rows(A, "ADMIN", sql`update client_requests set wanted = 'autre' where id = ${id}`)).rejects.toThrow();
    await expect(rows(A, "ADMIN", sql`update client_requests set form = '{"x":1}'::jsonb where id = ${id}`)).rejects.toThrow();
    // Seul l'effacement complet passe (anonymisation du client, ADR-048).
    expect(await rows(A, "ADMIN", sql`update client_requests set wanted = '', form = null where id = ${id} returning 1`)).toHaveLength(1);
    await expect(rows(A, "ADMIN", sql`update client_requests set source = 'LIEN' where id = ${id}`)).rejects.toThrow();
  });

  it("valeurs permises seulement ; tailles bornées", async () => {
    const o = await seedOrg(owner, "DemVals");
    await expect(newRequest(o, { wishedKind: "DATE" })).rejects.toThrow();
    await expect(newRequest(o, { wishedFrom: "2026-12-20", wishedTo: "2026-12-16" })).rejects.toThrow();
    await expect(newRequest(o, { wanted: "x".repeat(20_001) })).rejects.toThrow();
    await expect(newRequest(o, { contact: { ...base.contact, phone: "0".repeat(31) } })).rejects.toThrow();
    await expect(newRequest(o, { source: "AUTRE" as never })).rejects.toThrow();
    await newRequest(o, { wishedKind: "DATE", wishedDate: "2026-12-18", wishedFrom: "2026-12-18", wishedTo: "2026-12-18" });
    await expect(rows(o, "SYSTEM", sql`insert into inbound_emails (organization_id, message_id, raw) values (${o.orgId}, '<big@x>', ${JSON.stringify({ t: "x".repeat(270_000) })}::jsonb)`)).rejects.toThrow();
    await rows(o, "SYSTEM", sql`insert into inbound_emails (organization_id, message_id) values (${o.orgId}, '<dup@x>')`);
    await expect(rows(o, "SYSTEM", sql`insert into inbound_emails (organization_id, message_id) values (${o.orgId}, '<dup@x>')`)).rejects.toThrow();
    await expect(rows(o, "ADMIN", sql`insert into inbound_senders (organization_id, email) values (${o.orgId}, ' Majuscule@X.fr')`)).rejects.toThrow();
    // Catalogue : délai et durée habituelle bornés, case du lien modifiable par le dirigeant.
    const [item] = await rows(o, "ADMIN", sql`insert into catalog_items (organization_id, kind, label, unit, unit_price_cents, vat_category, created_by)
      values (${o.orgId}, 'ARTICLE', 'Carrelage', 'M2', 2500, 'NORMAL', ${o.adminId}) returning id, on_request_link`);
    expect(item!["on_request_link"]).toBe(false);
    await rows(o, "ADMIN", sql`update catalog_items set on_request_link = true, restock_days = 5, duration_minutes = 60 where id = ${item!["id"]}`);
    await expect(rows(o, "ADMIN", sql`update catalog_items set restock_days = 121 where id = ${item!["id"]}`)).rejects.toThrow();
    await expect(rows(o, "ADMIN", sql`update catalog_items set duration_minutes = 10 where id = ${item!["id"]}`)).rejects.toThrow();
  });

  it("effacer : réservé aux tâches de fond ; lien et adresse jamais effacés ; 3 adresses autorisées au plus", async () => {
    const o = await seedOrg(owner, "DemDel");
    const { id } = await newRequest(o);
    await expect(rows(o, "ADMIN", sql`delete from client_requests where id = ${id}`)).rejects.toThrow();
    await rows(o, "ADMIN", sql`insert into request_links (organization_id, token_sha256) values (${o.orgId}, ${hash("d-" + o.orgId)})`);
    await expect(rows(o, "SYSTEM", sql`delete from request_links`)).rejects.toThrow();
    for (const e of ["a@x.fr", "b@x.fr", "c@x.fr"]) await rows(o, "ADMIN", sql`insert into inbound_senders (organization_id, email) values (${o.orgId}, ${e})`);
    await expect(rows(o, "ADMIN", sql`insert into inbound_senders (organization_id, email) values (${o.orgId}, 'd@x.fr')`)).rejects.toThrow();
    await rows(o, "SYSTEM", sql`insert into inbound_emails (organization_id, message_id, request_id) values (${o.orgId}, '<del@x>', ${id})`);
    await rows(o, "SYSTEM", sql`delete from client_requests where id = ${id}`);
    // L'email reçu reste, sans demande (ajustement 5 de Nicolas).
    const [mail] = await rows(o, "SYSTEM", sql`select request_id from inbound_emails where message_id = '<del@x>'`);
    expect(mail!["request_id"]).toBeNull();
  });

  it("compteurs du jour : le plafond tient, même en parallèle", async () => {
    const o = await seedOrg(owner, "DemCount");
    const results = await Promise.all(Array.from({ length: 8 }, () => as(o, "SYSTEM", (tx) => bumpDailyCount(tx, "2026-12-16", "reading", 5))));
    expect(results.filter(Boolean)).toHaveLength(5);
    expect(await as(o, "SYSTEM", (tx) => bumpDailyCount(tx, "2026-12-17", "reading", 5))).toBe(true);
    expect(await as(o, "SYSTEM", (tx) => bumpDailyCount(tx, "2026-12-16", "link", 5))).toBe(true);
  });

  it("lecture prise une seule fois (ajustement 2 de Nicolas) ; prise abandonnée reprenable ; 3 échecs → à lire vous-même", async () => {
    const o = await seedOrg(owner, "DemClaim");
    const { id } = await newRequest(o);
    const now = new Date("2026-12-16T06:01:00Z");
    const claims = await Promise.all(Array.from({ length: 5 }, () => as(o, "SYSTEM", (tx) => claimReading(tx, id, now, { staleMs: 300_000, manual: false }))));
    expect(claims.filter((c) => c !== null)).toHaveLength(1);
    // Prise abandonnée depuis plus de 5 minutes : reprenable.
    expect(await as(o, "SYSTEM", (tx) => claimReading(tx, id, new Date(now.getTime() + 60_000), { staleMs: 300_000, manual: false }))).toBeNull();
    // La reprise compte un essai (l'appel abandonné a pu partir) : jamais d'appels sans fin.
    expect(await as(o, "SYSTEM", (tx) => claimReading(tx, id, new Date(now.getTime() + 301_000), { staleMs: 300_000, manual: false }))).toMatchObject({ readAttempts: 1 });
    for (let i = 0; i < 2; i++) {
      const t = new Date(now.getTime() + 400_000 + i * 3_600_000);
      await as(o, "SYSTEM", (tx) => finishReading(tx, id, { kind: "ECHEC", nextRetryAt: new Date(t.getTime() + 600_000), maxAttempts: 3 }));
      const [r] = await rows(o, "SYSTEM", sql`select reading_state, read_attempts from client_requests where id = ${id}`);
      if (i < 1) {
        expect(r).toEqual({ reading_state: "A_LIRE", read_attempts: i + 2 });
        // Pas avant le prochain essai.
        expect(await as(o, "SYSTEM", (tx) => claimReading(tx, id, t, { staleMs: 300_000, manual: false }))).toBeNull();
        expect(await as(o, "SYSTEM", (tx) => claimReading(tx, id, new Date(t.getTime() + 600_000), { staleMs: 300_000, manual: false }))).not.toBeNull();
      } else expect(r).toEqual({ reading_state: "A_LIRE_VOUS_MEME", read_attempts: 3 });
    }
    // Clic du dirigeant : reprend une demande « à lire vous-même ».
    expect(await as(o, "ADMIN", (tx) => claimReading(tx, id, new Date(now.getTime() + 86_400_000), { staleMs: 300_000, manual: true }))).not.toBeNull();
    await as(o, "ADMIN", (tx) => finishReading(tx, id, { kind: "LUE", reading: { lines: [] }, contact: { name: "Autre nom", email: "client@exemple.fr", phone: null, address: null } }));
    const [r] = await rows(o, "ADMIN", sql`select reading_state, contact_name, contact_email, contact_confirmed from client_requests where id = ${id}`);
    // Les coordonnées déjà données restent ; celles lues sont proposées, jamais confirmées.
    expect(r).toEqual({ reading_state: "LUE", contact_name: "Mme Payet", contact_email: "client@exemple.fr", contact_confirmed: false });
  });

  it("effacements planifiés : brut à 30 jours, indésirables à 30 jours, sans suite (même répondues, sans devis) à 12 mois", async () => {
    const o = await seedOrg(owner, "DemPurge");
    const now = new Date("2027-12-20T03:00:00Z");
    const old = await newRequest(o, { receivedAt: new Date("2026-12-19T03:00:00Z") });
    const young = await newRequest(o, { receivedAt: new Date("2026-12-21T03:00:00Z") });
    const spam = await newRequest(o, { readingState: "INDESIRABLE", receivedAt: new Date("2027-11-19T03:00:00Z") });
    const spamYoung = await newRequest(o, { readingState: "INDESIRABLE", receivedAt: new Date("2027-11-21T03:00:00Z") });
    // Répondue sans devis (choix de Nicolas, 16/12) : effacée à 12 mois comme les autres demandes sans suite.
    const done = await newRequest(o, { receivedAt: new Date("2025-12-01T03:00:00Z") });
    await rows(o, "SYSTEM", sql`update client_requests set status = 'TRAITEE' where id = ${done.id}`);
    const doneYoung = await newRequest(o, { receivedAt: new Date("2027-06-01T03:00:00Z") });
    await rows(o, "SYSTEM", sql`update client_requests set status = 'TRAITEE' where id = ${doneYoung.id}`);
    await rows(o, "SYSTEM", sql`insert into inbound_emails (organization_id, message_id, raw, received_at, request_id) values (${o.orgId}, '<old@x>', '{"a":1}'::jsonb, '2027-11-19T03:00Z', ${spam.id})`);
    await rows(o, "SYSTEM", sql`insert into request_daily_counts (organization_id, day) values (${o.orgId}, '2027-12-10'), (${o.orgId}, '2027-12-19')`);
    // Relecture Fable : une demande classée indésirable mais que le dirigeant traite reste ; les vieilles traces d'emails partent ;
    // une réponse en attente pour une demande effacée est retirée.
    const spamWorked = await newRequest(o, { readingState: "INDESIRABLE", receivedAt: new Date("2027-11-19T03:00:00Z") });
    await rows(o, "SYSTEM", sql`update client_requests set status = 'A_TRAITER' where id = ${spamWorked.id}`);
    await rows(o, "SYSTEM", sql`insert into inbound_emails (organization_id, message_id, raw, received_at) values (${o.orgId}, '<ancien@x>', null, '2026-12-01T03:00Z'), (${o.orgId}, '<recent@x>', null, '2027-06-01T03:00Z')`);
    const replyPayload = { requestId: old.id, to: "client@exemple.fr", subject: "Votre demande", text: "Bonjour", slot: null };
    const pending = await as(o, "SYSTEM", (tx) => createPendingAction(tx, { orgId: o.orgId, kind: "REQUEST_REPLY", payload: replyPayload, source: "demande" }));
    await expect(as(o, "ADMIN", (tx) => purgeRequests(tx, now))).rejects.toThrow();
    const out = await as(o, "SYSTEM", (tx) => purgeRequests(tx, now));
    expect(out).toEqual({ raw: 1, requests: 3, counts: 1, emails: 1 });
    const left = (await rows(o, "SYSTEM", sql`select id from client_requests`)).map((r) => r["id"]);
    expect(left.sort()).toEqual([young.id, spamYoung.id, doneYoung.id, spamWorked.id].sort());
    const mails = (await rows(o, "SYSTEM", sql`select message_id from inbound_emails`)).map((r) => r["message_id"]);
    expect(mails.sort()).toEqual(["<old@x>", "<recent@x>"]);
    const [act] = await rows(o, "SYSTEM", sql`select status from pending_actions where id = ${pending.id}`);
    expect(act).toEqual({ status: "REJECTED" });
    expect(left).not.toContain(old.id);
    const [mail] = await rows(o, "SYSTEM", sql`select raw, request_id from inbound_emails where message_id = '<old@x>'`);
    expect(mail).toEqual({ raw: null, request_id: null });
  });

  it("fonctions : lien et adresse résolus par empreinte ; liste des entreprises réservée à SYSTEM", async () => {
    const o = await seedOrg(owner, "DemFn");
    const l = hash("fn-l-" + o.orgId);
    const i = hash("fn-i-" + o.orgId);
    await rows(o, "ADMIN", sql`insert into request_links (organization_id, token_sha256) values (${o.orgId}, ${l})`);
    await rows(o, "ADMIN", sql`insert into inbound_addresses (organization_id, token_sha256, sealed) values (${o.orgId}, ${i}, ${sealed})`);
    const found = [...(await app.db.execute<{ organization_id: string; company_name: string }>(sql`select * from request_private.link_resolve(${l})`))];
    expect(found).toHaveLength(1);
    expect(found[0]!.organization_id).toBe(o.orgId);
    expect(found[0]!.company_name.length).toBeGreaterThan(0);
    expect([...(await app.db.execute(sql`select * from request_private.link_resolve(${hash("autre")})`))]).toHaveLength(0);
    expect([...(await app.db.execute<{ org: string | null }>(sql`select request_private.inbound_resolve(${i}) as org`))][0]!.org).toBe(o.orgId);
    await rows(o, "ADMIN", sql`update request_links set revoked_at = now()`);
    await rows(o, "ADMIN", sql`update inbound_addresses set revoked_at = now()`);
    expect([...(await app.db.execute(sql`select * from request_private.link_resolve(${l})`))]).toHaveLength(0);
    expect([...(await app.db.execute<{ org: string | null }>(sql`select request_private.inbound_resolve(${i}) as org`))][0]!.org).toBeNull();
    await expect(rows(o, "ADMIN", sql`select * from request_private.orgs_with_request_work()`)).rejects.toThrow();
    await newRequest(o);
    const orgs = await rows(o, "SYSTEM", sql`select * from request_private.orgs_with_request_work() as org`);
    expect(orgs.map((r) => r["org"])).toContain(o.orgId);
  });
});
