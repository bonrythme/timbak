import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { anonymizeClient } from "./anonymize.js";
import { withOrgContext, type ContextRole } from "./org-context.js";
import { approvePendingAction, createPendingAction } from "./pending-actions.js";
import { insertClientRequest } from "./requests.js";
import { appDb, ownerDb, seedIssuedInvoice, seedQuoteReadyOrg, type SeededOrg } from "./test-helpers.js";

/* T4.3 1b (ADR-048) — anonymiser un client : tout ce qui le nomme est vidé, factures et devis signés intacts, refus nets. */
const owner = ownerDb();
const app = appDb();
let A: SeededOrg;
let B: SeededOrg;
const NOW = new Date("2026-12-16T10:00:00Z");

beforeAll(async () => {
  A = await seedQuoteReadyOrg(owner, "anonA");
  B = await seedQuoteReadyOrg(owner, "anonB");
});
afterAll(async () => {
  await app.close();
  await owner.close();
});

const as = <T,>(o: SeededOrg, role: ContextRole, fn: Parameters<typeof withOrgContext<T>>[2]) =>
  withOrgContext(app.db, { orgId: o.orgId, userId: role === "FIELD" ? o.fieldId : o.adminId, role }, fn);
const anonymize = (o: SeededOrg, clientId: string) => as(o, "ADMIN", (tx) => anonymizeClient(tx, clientId, { userId: o.adminId, now: NOW, pack: null }));
const one = async <T,>(q: ReturnType<typeof sql>) => (await owner.db.execute<T & Record<string, unknown>>(q))[0]!;

/** Facture émise et payée en entier (108 €), donc plus rien à recevoir. */
async function paidInvoice(o: SeededOrg) {
  const inv = await seedIssuedInvoice(app, o, { clientEmail: "payet@exemple.fr" });
  await owner.db.execute(sql`insert into invoice_payments (organization_id, invoice_id, amount_cents, paid_on, method, created_by)
    values (${o.orgId}, ${inv.invoiceId}, 10800, '2026-12-15', 'VIREMENT', ${o.adminId})`);
  await owner.db.execute(sql`update clients set phone = '0692000000', siren = '732829320', kind = 'PARTICULIER' where id = ${inv.clientId}`);
  return inv;
}
async function mission(o: SeededOrg, clientId: string, status: "A_FAIRE" | "COMMENCEE" | "TERMINEE") {
  const started = status === "A_FAIRE" ? sql`null` : sql`now()`;
  const closed = status === "TERMINEE" ? sql`now()` : sql`null`;
  return (
    await one<{ id: string }>(sql`insert into missions (organization_id, title, client_id, status, started_at, closed_at, place, contact_name, contact_phone, instructions, steps, created_by)
      values (${o.orgId}, 'Salle de bain Payet', ${clientId}, ${status}, ${started}, ${closed}, '1 chemin des Lilas', 'Mme Payet', '0692000000', 'Code portail 1234',
        '["Dépose chez Payet"]'::jsonb, ${o.adminId}) returning id`)
  ).id;
}

describe("anonymiser un client", () => {
  it("vide la fiche, les missions, les demandes et les envois à valider ; facture et devis signé intacts ; une seule trace", async () => {
    const inv = await paidInvoice(A);
    const m = await mission(A, inv.clientId, "TERMINEE");
    const linked = await as(A, "SYSTEM", (tx) =>
      insertClientRequest(tx, { source: "COLLE", receivedAt: NOW, contact: { name: "Mme Payet", email: "payet@exemple.fr", phone: "0692000000", address: "1 chemin" }, wanted: "Refaire la salle de bain.", form: null, wishedKind: "ASAP", wishedDate: null, wishedFrom: "2026-12-16", wishedTo: "2026-12-30", readingState: "LUE" }).then((r) => r.id),
    );
    // Demande d'un autre client, venue d'une autre adresse : ne bouge pas.
    const other = await as(A, "SYSTEM", (tx) =>
      insertClientRequest(tx, { source: "COLLE", receivedAt: NOW, contact: { name: "M. Hoarau", email: "hoarau@exemple.fr", phone: null, address: null }, wanted: "Une clôture.", form: null, wishedKind: "ASAP", wishedDate: null, wishedFrom: "2026-12-16", wishedTo: "2026-12-30", readingState: "LUE" }).then((r) => r.id),
    );
    const reply = await as(A, "SYSTEM", (tx) =>
      createPendingAction(tx, { orgId: A.orgId, kind: "REQUEST_REPLY", payload: { requestId: linked, to: "payet@exemple.fr", subject: "Votre demande", text: "Bonjour Mme Payet", slot: null }, source: "demande" }),
    );
    const invoiceBefore = await one<{ snap: unknown; pdf: string; total: number }>(sql`select i.client_snapshot as snap, encode(d.pdf, 'hex') as pdf, i.total_ttc_cents as total
      from invoices i join invoice_documents d on d.invoice_id = i.id where i.id = ${inv.invoiceId}`);
    const quoteBefore = await one<{ snap: unknown; pdf: string }>(sql`select q.client_snapshot as snap, encode(d.pdf, 'hex') as pdf
      from quotes q join quote_documents d on d.quote_id = q.id where q.client_id = ${inv.clientId}`);

    expect(await anonymize(A, inv.clientId)).toEqual({ ok: true });

    const c = await one<Record<string, unknown>>(sql`select name, email, phone, address_line1, city, siren, archived_at, anonymized_at from clients where id = ${inv.clientId}`);
    expect(c).toMatchObject({ name: expect.stringMatching(/^Client anonymisé #[0-9A-F]{6}$/), email: null, phone: null, address_line1: null, city: null, siren: null });
    expect(c["archived_at"]).not.toBeNull();
    expect(c["anonymized_at"]).not.toBeNull();
    const mm = await one<Record<string, unknown>>(sql`select title, place, contact_name, contact_phone, instructions, steps from missions where id = ${m}`);
    expect(mm).toMatchObject({ place: null, contact_name: null, contact_phone: null, instructions: null, steps: [] });
    expect(String(mm["title"])).not.toContain("Payet");
    const r = await one<Record<string, unknown>>(sql`select contact_name, contact_email, contact_phone, contact_address, wanted, form, reading from client_requests where id = ${linked}`);
    expect(r).toEqual({ contact_name: null, contact_email: null, contact_phone: null, contact_address: null, wanted: "", form: null, reading: null });
    expect(await one(sql`select contact_email, wanted from client_requests where id = ${other}`)).toEqual({ contact_email: "hoarau@exemple.fr", wanted: "Une clôture." });
    const act = await one<{ status: string; payload: unknown }>(sql`select status, payload from pending_actions where id = ${reply.id}`);
    expect(act).toEqual({ status: "REJECTED", payload: { efface: true } });

    // Pièces légales : identiques à l'octet près.
    expect(await one(sql`select i.client_snapshot as snap, encode(d.pdf, 'hex') as pdf, i.total_ttc_cents as total
      from invoices i join invoice_documents d on d.invoice_id = i.id where i.id = ${inv.invoiceId}`)).toEqual(invoiceBefore);
    expect(await one(sql`select q.client_snapshot as snap, encode(d.pdf, 'hex') as pdf from quotes q join quote_documents d on d.quote_id = q.id where q.client_id = ${inv.clientId}`)).toEqual(quoteBefore);

    // Trace sans donnée personnelle ; deuxième passage : rien de plus.
    const audit = await owner.db.execute(sql`select * from audit_logs where entity_id = ${inv.clientId} and action = 'CLIENT_ANONYMIZED'`);
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit[0])).not.toMatch(/Payet|payet@/);
    expect(await anonymize(A, inv.clientId)).toEqual({ ok: true });
    expect(await owner.db.execute(sql`select 1 from audit_logs where entity_id = ${inv.clientId} and action = 'CLIENT_ANONYMIZED'`)).toHaveLength(1);
  });

  it("garde le SIREN d'un client professionnel", async () => {
    const inv = await paidInvoice(A);
    await owner.db.execute(sql`update clients set kind = 'PROFESSIONNEL' where id = ${inv.clientId}`);
    expect(await anonymize(A, inv.clientId)).toEqual({ ok: true });
    expect(await one(sql`select siren from clients where id = ${inv.clientId}`)).toEqual({ siren: "732829320" });
  });

  it("refuse si une facture reste à payer, une mission est ouverte ou un envoi part : rien n'est modifié", async () => {
    const unpaid = await seedIssuedInvoice(app, A, { clientEmail: "payet@exemple.fr" });
    expect(await anonymize(A, unpaid.clientId)).toEqual({ error: "FACTURE_EN_COURS" });

    for (const status of ["A_FAIRE", "COMMENCEE"] as const) {
      const inv = await paidInvoice(A);
      await mission(A, inv.clientId, status);
      expect(await anonymize(A, inv.clientId)).toEqual({ error: "MISSION_EN_COURS" });
      expect(await one(sql`select name, anonymized_at from clients where id = ${inv.clientId}`)).toEqual({ name: "Mme Payet", anonymized_at: null });
    }

    const inv = await paidInvoice(A);
    const payload = { invoiceId: inv.invoiceId, invoiceNumber: inv.number, pdfSha256: "a".repeat(64), totalTtcCents: 10800, to: "payet@exemple.fr", subject: "Facture", text: "Bonjour" };
    const a = await as(A, "ADMIN", (tx) => createPendingAction(tx, { orgId: A.orgId, kind: "INVOICE_EMAIL", payload, source: "dirigeant" }));
    await as(A, "ADMIN", (tx) => approvePendingAction(tx, { id: a.id, userId: A.adminId, payloadSha256: a.payloadSha256, now: new Date(), approvalId: crypto.randomUUID() }));
    expect(await anonymize(A, inv.clientId)).toEqual({ error: "ACTION_EN_COURS" });
    expect(await one(sql`select anonymized_at from clients where id = ${inv.clientId}`)).toEqual({ anonymized_at: null });
    expect(await one(sql`select status from pending_actions where id = ${a.id}`)).toEqual({ status: "APPROVED" });
  });

  it("autre entreprise ou identifiant invalide : introuvable, rien ne bouge", async () => {
    const inv = await paidInvoice(A);
    expect(await anonymize(B, inv.clientId)).toEqual({ error: "INTROUVABLE" });
    expect(await anonymize(A, "pas-un-id")).toEqual({ error: "INTROUVABLE" });
    expect(await one(sql`select anonymized_at from clients where id = ${inv.clientId}`)).toEqual({ anonymized_at: null });
  });
});
