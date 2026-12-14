import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withOrgContext, type OrgContext } from "./org-context.js";
import { appDb, ownerDb, seedQuoteReadyOrg, seedSignedQuote, type SeededOrg } from "./test-helpers.js";

/*
 * T2.4 étape 3b (ADR-033) — verrous de la migration 0017 : essais de dépôt, fichier officiel, statuts lus pour nos
 * factures, « Encaissée » par paiement. Isolés par entreprise, dirigeant ou tâche de fond seulement, clés composées,
 * un seul dépôt réussi par facture, passages d'état gardés.
 */
const owner = ownerDb();
const app = appDb();
let A: SeededOrg;
let B: SeededOrg;

type Role = "ADMIN" | "FIELD" | "SYSTEM";
const ctx = (o: SeededOrg, role: Role = "ADMIN"): OrgContext => ({ orgId: o.orgId, userId: role === "FIELD" ? o.fieldId : o.adminId, role });
const as = <T>(o: SeededOrg, fn: Parameters<typeof withOrgContext<T>>[2], role: Role = "ADMIN") => withOrgContext<T>(app.db, ctx(o, role), fn);
const one = async (o: SeededOrg, q: ReturnType<typeof sql>, role: Role = "ADMIN") => as(o, async (tx) => (await tx.execute<{ id: string }>(q))[0]!.id, role);
const PDF = Buffer.from("%PDF-1.7 ".padEnd(200, "x"));
const HASH = "a".repeat(64);
const SNAP = sql`'{"x":1}'::jsonb`;
let platformSeq = 1_000 + Math.floor(Math.random() * 1_000_000);

/** Facture émise minimale, faite comme le serveur. */
async function issued(o: SeededOrg): Promise<string> {
  const q = await seedSignedQuote(app, o);
  return as(o, async (tx) => {
    const id = (
      await tx.execute<{ id: string }>(sql`insert into invoices (organization_id, kind, client_id, payment_days, operation_date, created_by)
        values (${o.orgId}, 'FACTURE', ${q.clientId}, 30, '2026-12-14', ${o.adminId}) returning id`)
    )[0]!.id;
    await tx.execute(sql`insert into invoice_lines (organization_id, invoice_id, position, label, unit, qty_milli, unit_price_cents, vat_category, nature)
      values (${o.orgId}, ${id}, 0, 'Pose', 'HEURE', 1000, 9000, 'NORMAL', 'SERVICE')`);
    const c = await tx.execute<{ seq: number }>(sql`insert into invoice_counters (organization_id, series, year, last_seq) values (${o.orgId}, 'F', 2026, 1)
      on conflict (organization_id, series, year) do update set last_seq = invoice_counters.last_seq + 1 returning last_seq as seq`);
    const seq = c[0]!.seq;
    await tx.execute(sql`update invoice_lines set vat_bp = 2000, line_total_cents = 9000 where invoice_id = ${id}`);
    await tx.execute(sql`insert into invoice_vat_totals (organization_id, invoice_id, vat_bp, base_cents, vat_cents) values (${o.orgId}, ${id}, 2000, 9000, 1800)`);
    await tx.execute(sql`insert into invoice_documents (organization_id, invoice_id, pdf, sha256) values (${o.orgId}, ${id}, ${PDF}, ${HASH})`);
    await tx.execute(sql`update invoices set status = 'EMISE', series = 'F', year = 2026, seq = ${seq}, number = ${`F-2026-${String(seq).padStart(4, "0")}`}, issued_on = '2026-12-14',
      due_on = '2027-01-13', operation_nature = 'SERVICES', charges_vat = true, total_ht_cents = 9000, total_vat_cents = 1800, total_ttc_cents = 10800,
      company_snapshot = ${SNAP}, client_snapshot = ${SNAP}, mentions_snapshot = ${SNAP}, issued_by = ${o.adminId}, issued_at = now(), updated_at = now() where id = ${id}`);
    return id;
  });
}
const outgoing = (o: SeededOrg, inv: string, state = "EN_ATTENTE", role: Role = "ADMIN") =>
  one(
    o,
    sql`insert into einvoice_outgoing (organization_id, invoice_id, state, execute_at, requested_by, requested_at, settled_at, platform_invoice_id)
      values (${o.orgId}, ${inv}, ${state}::einvoice_outgoing_state, now(), ${o.adminId}, now(), ${state === "EN_ATTENTE" ? null : sql`now()`}, ${state === "DEPOSEE" ? platformSeq++ : null}) returning id`,
    role,
  );
const payment = (o: SeededOrg, inv: string) =>
  one(o, sql`insert into invoice_payments (organization_id, invoice_id, paid_on, method, amount_cents, created_by) values (${o.orgId}, ${inv}, '2026-12-14', 'VIREMENT', 5000, ${o.adminId}) returning id`);
const report = (o: SeededOrg, inv: string, pay: string, role: Role = "ADMIN") =>
  one(o, sql`insert into einvoice_payment_reports (organization_id, payment_id, invoice_id, amount_cents, paid_on, state) values (${o.orgId}, ${pay}, ${inv}, 5000, '2026-12-14', 'EN_ATTENTE') returning id`, role);
const failMsg = (re: RegExp) => ({ cause: { message: expect.stringMatching(re) } });

beforeAll(async () => {
  A = await seedQuoteReadyOrg(owner, "EnvoiA");
  B = await seedQuoteReadyOrg(owner, "EnvoiB");
});
afterAll(async () => {
  await owner.close();
  await app.close();
});

describe("envoi électronique (migration 0017)", () => {
  it("une entreprise ne lit ni n'écrit les données de l'autre ; le salarié ne lit rien", async () => {
    const inv = await issued(A);
    const out = await outgoing(A, inv);
    await as(A, (tx) => tx.execute(sql`insert into einvoice_outgoing_files (organization_id, outgoing_id, content, sha256) values (${A.orgId}, ${out}, ${PDF}, ${HASH})`));
    await as(A, (tx) => tx.execute(sql`insert into einvoice_outgoing_events (organization_id, invoice_id, platform_event_id, status_code, occurred_at) values (${A.orgId}, ${inv}, ${platformSeq++}, 'fr:202', now())`));
    await report(A, inv, await payment(A, inv));
    for (const t of ["einvoice_outgoing", "einvoice_outgoing_files", "einvoice_outgoing_events", "einvoice_payment_reports"]) {
      expect(await as(B, async (tx) => (await tx.execute(sql`select 1 from ${sql.identifier(t)}`)).length)).toBe(0);
      expect(await as(A, async (tx) => (await tx.execute(sql`select 1 from ${sql.identifier(t)}`)).length, "FIELD")).toBe(0);
      expect(await as(A, async (tx) => (await tx.execute(sql`select 1 from ${sql.identifier(t)}`)).length, "SYSTEM")).toBeGreaterThan(0);
    }
    // Clés composées : B ne peut pas viser une facture ou un dépôt de A, même en écrivant son propre identifiant.
    await expect(outgoing(B, inv)).rejects.toThrow();
    await expect(as(B, (tx) => tx.execute(sql`insert into einvoice_outgoing_files (organization_id, outgoing_id, content, sha256) values (${B.orgId}, ${out}, ${PDF}, ${HASH})`))).rejects.toThrow();
    await expect(outgoing(A, inv, "EN_ATTENTE", "FIELD")).rejects.toThrow();
  });

  it("un seul essai vivant et un seul dépôt réussi par facture", async () => {
    const inv = await issued(A);
    await outgoing(A, inv);
    await expect(outgoing(A, inv)).rejects.toMatchObject(failMsg(/einvoice_outgoing_open_uq/));
    await outgoing(A, inv, "PAS_ENVOYEE");
    const inv2 = await issued(A);
    await outgoing(A, inv2, "DEPOSEE");
    await expect(outgoing(A, inv2, "DEPOSEE")).rejects.toMatchObject(failMsg(/einvoice_outgoing_deposited_uq/));
  });

  it("passages d'état gardés, colonnes figées, jamais de suppression", async () => {
    const inv = await issued(A);
    const out = await outgoing(A, inv);
    await expect(as(A, (tx) => tx.execute(sql`update einvoice_outgoing set execute_at = now() + interval '1 hour' where id = ${out}`))).rejects.toMatchObject(failMsg(/permission denied/));
    await expect(owner.db.execute(sql`update einvoice_outgoing set execute_at = now() + interval '1 hour' where id = ${out}`)).rejects.toMatchObject(failMsg(/figée/));
    await expect(owner.db.execute(sql`delete from einvoice_outgoing where id = ${out}`)).rejects.toMatchObject(failMsg(/ajout seulement/));
    await as(A, (tx) => tx.execute(sql`update einvoice_outgoing set state = 'INCERTAIN', settled_at = now() where id = ${out}`), "SYSTEM");
    await expect(as(A, (tx) => tx.execute(sql`update einvoice_outgoing set state = 'EN_ATTENTE', settled_at = null where id = ${out}`), "SYSTEM")).rejects.toMatchObject(failMsg(/Passage interdit/));
    await as(A, (tx) => tx.execute(sql`update einvoice_outgoing set state = 'DEPOSEE', platform_invoice_id = ${platformSeq++} where id = ${out}`), "SYSTEM");
    await expect(as(A, (tx) => tx.execute(sql`update einvoice_outgoing set state = 'PAS_ENVOYEE', platform_invoice_id = null, failure = 'x' where id = ${out}`))).rejects.toThrow();
    await expect(as(A, (tx) => tx.execute(sql`delete from einvoice_outgoing where id = ${out}`))).rejects.toThrow();
    // Raison seulement sur « pas envoyée ».
    await expect(
      one(A, sql`insert into einvoice_outgoing (organization_id, invoice_id, state, execute_at, requested_by, requested_at, failure) values (${A.orgId}, ${await issued(A)}, 'EN_ATTENTE', now(), ${A.adminId}, now(), 'non') returning id`),
    ).rejects.toThrow();
  });

  it("fichier officiel et statuts lus : ajout seulement", async () => {
    const inv = await issued(A);
    const out = await outgoing(A, inv);
    await as(A, (tx) => tx.execute(sql`insert into einvoice_outgoing_files (organization_id, outgoing_id, content, sha256) values (${A.orgId}, ${out}, ${PDF}, ${HASH})`));
    await expect(as(A, (tx) => tx.execute(sql`insert into einvoice_outgoing_files (organization_id, outgoing_id, content, sha256) values (${A.orgId}, ${out}, ${PDF}, ${HASH})`))).rejects.toThrow();
    await expect(as(A, (tx) => tx.execute(sql`update einvoice_outgoing_files set sha256 = ${"b".repeat(64)} where outgoing_id = ${out}`))).rejects.toThrow();
    const ev = platformSeq++;
    await as(A, (tx) => tx.execute(sql`insert into einvoice_outgoing_events (organization_id, invoice_id, platform_event_id, status_code, reason_code, note, occurred_at) values (${A.orgId}, ${inv}, ${ev}, 'fr:210', 'TX_TVA_ERR', 'Taux faux', now())`));
    await expect(as(A, (tx) => tx.execute(sql`insert into einvoice_outgoing_events (organization_id, invoice_id, platform_event_id, status_code, occurred_at) values (${A.orgId}, ${inv}, ${ev}, 'fr:205', now())`))).rejects.toThrow();
    await expect(as(A, (tx) => tx.execute(sql`delete from einvoice_outgoing_events where invoice_id = ${inv}`))).rejects.toThrow();
  });

  it("« Encaissée » : un rapport par paiement, passages comme une demande de statut", async () => {
    const inv = await issued(A);
    const pay = await payment(A, inv);
    const r = await report(A, inv, pay);
    await expect(report(A, inv, pay)).rejects.toMatchObject(failMsg(/einvoice_payment_reports_payment_uq/));
    await as(A, (tx) => tx.execute(sql`update einvoice_payment_reports set state = 'ANNULEE', settled_at = now() where id = ${r}`));
    await expect(as(A, (tx) => tx.execute(sql`update einvoice_payment_reports set state = 'ENVOYEE' where id = ${r}`))).rejects.toMatchObject(failMsg(/Passage de statut interdit/));
    await expect(report(B, inv, pay)).rejects.toThrow();
    // Migration 0019 : une réclamation dont l'appel n'est pas parti revient en attente ; jamais après un envoi.
    const pay2 = await payment(A, inv);
    const r2 = await report(A, inv, pay2);
    await as(A, (tx) => tx.execute(sql`update einvoice_payment_reports set state = 'INCERTAINE', settled_at = now() where id = ${r2}`), "SYSTEM");
    await as(A, (tx) => tx.execute(sql`update einvoice_payment_reports set state = 'EN_ATTENTE', settled_at = null where id = ${r2}`), "SYSTEM");
    await as(A, (tx) => tx.execute(sql`update einvoice_payment_reports set state = 'INCERTAINE', settled_at = now() where id = ${r2}`), "SYSTEM");
    await as(A, (tx) => tx.execute(sql`update einvoice_payment_reports set state = 'ENVOYEE', platform_event_id = ${platformSeq++} where id = ${r2}`), "SYSTEM");
    await expect(as(A, (tx) => tx.execute(sql`update einvoice_payment_reports set state = 'EN_ATTENTE', settled_at = null where id = ${r2}`), "SYSTEM")).rejects.toMatchObject(failMsg(/Passage de statut interdit/));
    await expect(owner.db.execute(sql`delete from einvoice_payment_reports where id = ${r2}`)).rejects.toMatchObject(failMsg(/ajout seulement/));
  });

  it("copie figée de la facture (migration 0018) : isolée, salarié exclu, ajout seulement", async () => {
    const inv = await issued(A);
    await as(A, (tx) => tx.execute(sql`insert into einvoice_invoice_data (organization_id, invoice_id, frozen) values (${A.orgId}, ${inv}, ${SNAP})`));
    const count = (o: SeededOrg, role: Role) => as(o, async (tx) => (await tx.execute(sql`select 1 from einvoice_invoice_data where invoice_id = ${inv}`)).length, role);
    expect(await count(A, "ADMIN")).toBe(1);
    expect(await count(A, "SYSTEM")).toBe(1);
    expect(await count(A, "FIELD")).toBe(0);
    expect(await count(B, "ADMIN")).toBe(0);
    expect(await count(B, "SYSTEM")).toBe(0);
    // B ne peut pas écrire une copie pour une facture de A ; le salarié n'écrit rien ; jamais de changement.
    await expect(as(B, (tx) => tx.execute(sql`insert into einvoice_invoice_data (organization_id, invoice_id, frozen) values (${B.orgId}, ${inv}, ${SNAP})`))).rejects.toThrow();
    const other = await issued(A);
    await expect(as(A, (tx) => tx.execute(sql`insert into einvoice_invoice_data (organization_id, invoice_id, frozen) values (${A.orgId}, ${other}, ${SNAP})`), "FIELD")).rejects.toThrow();
    await expect(owner.db.execute(sql`update einvoice_invoice_data set frozen = '{"y":2}'::jsonb where invoice_id = ${inv}`)).rejects.toThrow();
    await expect(owner.db.execute(sql`delete from einvoice_invoice_data where invoice_id = ${inv}`)).rejects.toThrow();
  });

  it("le curseur des factures envoyées peut bouger, la garde de 3a tient toujours", async () => {
    const siren = String(200_000_000 + Math.floor(Math.random() * 99_999_999));
    const c = await one(
      A,
      sql`insert into einvoice_connections (organization_id, siren, env, token_ciphertext, state, activated_at, connected_by, connected_at)
        values (${A.orgId}, ${siren}, 'SANDBOX', decode(repeat('ab', 40), 'hex'), 'ACTIF', now(), ${A.adminId}, now()) returning id`,
    ).catch(async () => (await owner.db.execute<{ id: string }>(sql`select id from einvoice_connections where organization_id = ${A.orgId}`))[0]!.id);
    await as(A, (tx) => tx.execute(sql`update einvoice_connections set out_invoice_cursor = 42 where id = ${c}`), "SYSTEM");
    await expect(as(A, (tx) => tx.execute(sql`update einvoice_connections set siren = '123456789' where id = ${c}`))).rejects.toThrow();
  });
});
