import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  cancelPaymentReport,
  claimOutgoing,
  claimPaymentReport,
  dueOutgoing,
  duePaymentReports,
  ingestOutgoingEvents,
  keepOutgoingFile,
  outgoingForInvoices,
  queueOutgoing,
  resolveUncertain,
  settleOutgoing,
  settlePaymentReport,
  uncertainOutgoing,
} from "./einvoice-outgoing.js";
import { cancelPayment, recordPayment } from "./invoice-payments.js";
import { withOrgContext, type OrgContext, type Tx } from "./org-context.js";
import { appDb, ownerDb, seedQuoteReadyOrg, seedSignedQuote, type SeededOrg } from "./test-helpers.js";

/*
 * T2.4 étape 3b (ADR-033) — file des dépôts et des « Encaissée » : un seul essai vivant, fichier officiel gardé avant le
 * dépôt, dépôt incertain tranché par relecture, paiements déjà notés envoyés au passage « déposée », paiement annulé
 * avant la lecture jamais envoyé, statuts lus rangés sous la bonne facture. Isolés par entreprise.
 */
const owner = ownerDb();
const app = appDb();
let A: SeededOrg;
let B: SeededOrg;

const ctx = (o: SeededOrg, role: "ADMIN" | "SYSTEM" = "ADMIN"): OrgContext => ({ orgId: o.orgId, userId: o.adminId, role });
const as = <T>(o: SeededOrg, fn: (tx: Tx) => Promise<T>, role: "ADMIN" | "SYSTEM" = "ADMIN") => withOrgContext<T>(app.db, ctx(o, role), fn);
const PDF = Buffer.from("%PDF-1.7 ".padEnd(200, "x"));
const NOW = new Date("2026-12-14T10:00:00Z");
let platformSeq = 5_000_000 + Math.floor(Math.random() * 1_000_000);

/** Facture émise minimale (prestation par défaut), faite comme le serveur. */
async function issued(o: SeededOrg, opt: { nature?: "SERVICE" | "BIEN"; debits?: boolean } = {}): Promise<string> {
  const q = await seedSignedQuote(app, o);
  const mentions = JSON.stringify({ vatOnDebits: opt.debits ? "Option pour le paiement de la taxe d'après les débits" : null });
  return as(o, async (tx) => {
    const id = (
      await tx.execute<{ id: string }>(sql`insert into invoices (organization_id, kind, client_id, payment_days, operation_date, created_by)
        values (${o.orgId}, 'FACTURE', ${q.clientId}, 30, '2026-12-14', ${o.adminId}) returning id`)
    )[0]!.id;
    await tx.execute(sql`insert into invoice_lines (organization_id, invoice_id, position, label, unit, qty_milli, unit_price_cents, vat_category, nature)
      values (${o.orgId}, ${id}, 0, 'Pose', 'HEURE', 1000, 9000, 'NORMAL', ${opt.nature ?? "SERVICE"}::line_nature)`);
    const c = await tx.execute<{ seq: number }>(sql`insert into invoice_counters (organization_id, series, year, last_seq) values (${o.orgId}, 'F', 2026, 1)
      on conflict (organization_id, series, year) do update set last_seq = invoice_counters.last_seq + 1 returning last_seq as seq`);
    const seq = c[0]!.seq;
    await tx.execute(sql`update invoice_lines set vat_bp = 2000, line_total_cents = 9000 where invoice_id = ${id}`);
    await tx.execute(sql`insert into invoice_vat_totals (organization_id, invoice_id, vat_bp, base_cents, vat_cents) values (${o.orgId}, ${id}, 2000, 9000, 1800)`);
    await tx.execute(sql`insert into invoice_documents (organization_id, invoice_id, pdf, sha256) values (${o.orgId}, ${id}, ${PDF}, ${"a".repeat(64)})`);
    await tx.execute(sql`update invoices set status = 'EMISE', series = 'F', year = 2026, seq = ${seq}, number = ${`F-2026-${String(seq).padStart(4, "0")}`}, issued_on = '2026-12-14',
      due_on = '2027-01-13', operation_nature = 'SERVICES', charges_vat = true, total_ht_cents = 9000, total_vat_cents = 1800, total_ttc_cents = 10800,
      company_snapshot = '{"x":1}'::jsonb, client_snapshot = '{"x":1}'::jsonb, mentions_snapshot = ${mentions}::jsonb, issued_by = ${o.adminId}, issued_at = now(), updated_at = now() where id = ${id}`);
    return id;
  });
}
const pay = (o: SeededOrg, inv: string, amountCents = 5000) =>
  as(o, async (tx) => {
    const r = await recordPayment(tx, inv, { paidOn: "2026-12-13", method: "VIREMENT", amountCents }, o.adminId);
    if ("error" in r) throw new Error(r.error);
    return r.id;
  });
/** File + réclamation + fichier + dépôt réussi : la facture est « déposée ». */
async function deposit(o: SeededOrg, inv: string): Promise<{ outId: string; pid: number }> {
  const q = await as(o, (tx) => queueOutgoing(tx, inv, o.adminId, NOW));
  if ("error" in q) throw new Error(q.error);
  const pid = platformSeq++;
  await as(o, async (tx) => {
    expect(await claimOutgoing(tx, q.id, NOW)).toMatchObject({ id: q.id, invoiceId: inv });
    await keepOutgoingFile(tx, q.id, PDF);
    expect(await settleOutgoing(tx, q.id, { deposited: { platformId: pid } }, NOW)).toBe("OK");
  }, "SYSTEM");
  return { outId: q.id, pid };
}
/** Paiement noté il y a `minutes` minutes (délai minimum avant « Encaissée », 14/12). */
async function agePayment(paymentId: string, minutes: number) {
  await owner.db.execute(sql`alter table invoice_payments disable trigger invoice_payments_no_change`);
  try {
    await owner.db.execute(sql`update invoice_payments set created_at = now() - make_interval(mins => ${minutes}) where id = ${paymentId}`);
  } finally {
    await owner.db.execute(sql`alter table invoice_payments enable always trigger invoice_payments_no_change`);
  }
}
const reportsOf = (o: SeededOrg, inv: string) =>
  as(o, async (tx) => tx.execute<{ payment_id: string; state: string; amount_cents: string }>(sql`select payment_id, state, amount_cents from einvoice_payment_reports where invoice_id = ${inv} order by created_at`));

beforeAll(async () => {
  A = await seedQuoteReadyOrg(owner, "FileA");
  B = await seedQuoteReadyOrg(owner, "FileB");
});
afterAll(async () => {
  await owner.close();
  await app.close();
});

describe("file des dépôts", () => {
  it("un seul essai vivant ; une facture déposée ne se redépose pas ; brouillon refusé", async () => {
    const inv = await issued(A);
    const q = await as(A, (tx) => queueOutgoing(tx, inv, A.adminId, NOW));
    expect(q).toMatchObject({ id: expect.any(String) });
    expect(await as(A, (tx) => queueOutgoing(tx, inv, A.adminId, NOW))).toEqual({ error: "EN_COURS" });
    const id = (q as { id: string }).id;
    await as(A, async (tx) => {
      await claimOutgoing(tx, id, NOW);
      await settleOutgoing(tx, id, { deposited: { platformId: platformSeq++ } }, NOW);
    }, "SYSTEM");
    expect(await as(A, (tx) => queueOutgoing(tx, inv, A.adminId, NOW))).toEqual({ error: "DEJA_DEPOSEE" });
    expect(await as(A, (tx) => queueOutgoing(tx, "00000000-0000-4000-8000-000000000000", A.adminId, NOW))).toEqual({ error: "INTROUVABLE" });
  });

  it("réclamation : à l'heure seulement, une seule gagne ; trancher deux fois est refusé", async () => {
    const inv = await issued(A);
    const later = new Date(NOW.getTime() + 60_000);
    const q = (await as(A, (tx) => queueOutgoing(tx, inv, A.adminId, later))) as { id: string };
    expect(await as(A, (tx) => dueOutgoing(tx, NOW, 10), "SYSTEM")).not.toContain(q.id);
    expect(await as(A, (tx) => claimOutgoing(tx, q.id, NOW), "SYSTEM")).toBeNull();
    expect(await as(A, (tx) => dueOutgoing(tx, later, 10), "SYSTEM")).toContain(q.id);
    const [a, b] = await Promise.all([as(A, (tx) => claimOutgoing(tx, q.id, later), "SYSTEM"), as(A, (tx) => claimOutgoing(tx, q.id, later), "SYSTEM")]);
    expect([a, b].filter((x) => x !== null)).toHaveLength(1);
    expect((await as(A, (tx) => uncertainOutgoing(tx), "SYSTEM")).map((u) => u.id)).toContain(q.id);
    expect(await as(A, (tx) => settleOutgoing(tx, q.id, { failed: "La plateforme a refusé la facture." }, later), "SYSTEM")).toBe("OK");
    expect(await as(A, (tx) => settleOutgoing(tx, q.id, { deposited: { platformId: platformSeq++ } }, later), "SYSTEM")).toBe("DEJA_TRANCHE");
    expect(await as(A, (tx) => outgoingForInvoices(tx, [inv]))).toEqual(new Map([[inv, expect.objectContaining({ state: "PAS_ENVOYEE", failure: "La plateforme a refusé la facture." })]]));
    // Après « pas envoyée », un nouvel essai est permis.
    expect(await as(A, (tx) => queueOutgoing(tx, inv, A.adminId, later))).toMatchObject({ id: expect.any(String) });
  });

  it("fichier officiel gardé avant le dépôt ; dépôt incertain retrouvé → déposée avec ce fichier ; absent → pas envoyée", async () => {
    const inv = await issued(A);
    const q = (await as(A, (tx) => queueOutgoing(tx, inv, A.adminId, NOW))) as { id: string };
    await as(A, async (tx) => {
      await claimOutgoing(tx, q.id, NOW);
      await keepOutgoingFile(tx, q.id, PDF);
    }, "SYSTEM");
    const kept = await as(A, async (tx) => tx.execute<{ n: number }>(sql`select count(*)::int as n from einvoice_outgoing_files where outgoing_id = ${q.id}`));
    expect(kept[0]!.n).toBe(1);
    const pid = platformSeq++;
    await as(A, (tx) => resolveUncertain(tx, q.id, pid, NOW), "SYSTEM");
    expect((await as(A, (tx) => outgoingForInvoices(tx, [inv]))).get(inv)).toMatchObject({ state: "DEPOSEE", platformInvoiceId: pid });
    const audit = await as(A, async (tx) => tx.execute<{ n: number }>(sql`select count(*)::int as n from audit_logs where action = 'EINVOICE_SENT' and entity_id = ${inv}`));
    expect(audit[0]!.n).toBe(1);

    const inv2 = await issued(A);
    const q2 = (await as(A, (tx) => queueOutgoing(tx, inv2, A.adminId, NOW))) as { id: string };
    await as(A, async (tx) => {
      await claimOutgoing(tx, q2.id, NOW);
      await resolveUncertain(tx, q2.id, null, NOW);
    }, "SYSTEM");
    expect((await as(A, (tx) => outgoingForInvoices(tx, [inv2]))).get(inv2)).toMatchObject({ state: "PAS_ENVOYEE" });
  });
});

describe("« Encaissée »", () => {
  it("paiement noté avant le dépôt → rapport créé au passage « déposée » ; noté après → créé tout de suite", async () => {
    const inv = await issued(A);
    const p1 = await pay(A, inv, 3000);
    expect(await reportsOf(A, inv)).toHaveLength(0);
    await deposit(A, inv);
    expect((await reportsOf(A, inv)).map((r) => [r.payment_id, r.state])).toEqual([[p1, "EN_ATTENTE"]]);
    const p2 = await pay(A, inv, 2000);
    expect((await reportsOf(A, inv)).map((r) => [r.payment_id, Number(r.amount_cents)])).toEqual([
      [p1, 3000],
      [p2, 2000],
    ]);
  });

  it("aucun rapport pour une vente de biens ni avec l'option débits", async () => {
    for (const opt of [{ nature: "BIEN" as const }, { debits: true }]) {
      const inv = await issued(A, opt);
      await pay(A, inv);
      await deposit(A, inv);
      await pay(A, inv, 100);
      expect(await reportsOf(A, inv)).toHaveLength(0);
    }
  });

  it("paiement annulé avant la lecture → rapport annulé, jamais envoyé ; annulé après l'envoi → reste envoyé", async () => {
    const inv = await issued(A);
    await deposit(A, inv);
    const p1 = await pay(A, inv, 1000);
    expect(await as(A, (tx) => cancelPayment(tx, inv, p1, A.adminId))).toBe("OK");
    expect((await reportsOf(A, inv)).map((r) => r.state)).toEqual(["ANNULEE"]);
    const cancelled = (await as(A, async (tx) => tx.execute<{ id: string }>(sql`select id from einvoice_payment_reports where payment_id = ${p1}`)))[0]!.id;
    expect(await as(A, (tx) => duePaymentReports(tx, 50), "SYSTEM")).not.toContain(cancelled);

    const p2 = await pay(A, inv, 2000);
    const mine = (await as(A, async (tx) => tx.execute<{ id: string }>(sql`select id from einvoice_payment_reports where payment_id = ${p2}`)))[0]!.id;
    // Moins de 10 minutes après la saisie : pas encore dû ; au-delà : dû.
    expect(await as(A, (tx) => duePaymentReports(tx, 50), "SYSTEM")).not.toContain(mine);
    await agePayment(p2, 11);
    const due = await as(A, (tx) => duePaymentReports(tx, 50), "SYSTEM");
    expect(due).toContain(mine);
    const claimed = await as(A, (tx) => claimPaymentReport(tx, mine, NOW), "SYSTEM");
    expect(claimed).toMatchObject({ id: mine, amountCents: 2000, paidOn: "2026-12-13", platformInvoiceId: expect.any(Number) });
    expect(await as(A, (tx) => claimPaymentReport(tx, mine, NOW), "SYSTEM")).toBeNull();
    await as(A, (tx) => settlePaymentReport(tx, mine, { state: "ENVOYEE", eventId: platformSeq++ }, NOW), "SYSTEM");
    expect(await as(A, (tx) => cancelPayment(tx, inv, p2, A.adminId))).toBe("OK");
    expect((await reportsOf(A, inv)).map((r) => r.state)).toEqual(["ANNULEE", "ENVOYEE"]);
    const audit = await as(A, async (tx) => tx.execute<{ n: number }>(sql`select count(*)::int as n from audit_logs where action = 'EINVOICE_PAYMENT_REPORTED' and entity_id = ${p2}`));
    expect(audit[0]!.n).toBe(1);
    expect(await as(A, (tx) => cancelPaymentReport(tx, p2, NOW))).toBe("DEJA_ENVOYE");
  });
});

describe("statuts lus pour nos factures", () => {
  it("rangés sous la bonne facture (idempotent), motif et note gardés ; « Encaissée » incertaine tranchée ; autre entreprise ignorée", async () => {
    const inv = await issued(A);
    const { pid } = await deposit(A, inv);
    const p = await pay(A, inv, 4000);
    const rid = (await as(A, async (tx) => tx.execute<{ id: string }>(sql`select id from einvoice_payment_reports where payment_id = ${p}`)))[0]!.id;
    await as(A, async (tx) => {
      await claimPaymentReport(tx, rid, NOW);
      await settlePaymentReport(tx, rid, { state: "INCERTAINE" }, NOW);
    }, "SYSTEM");
    const e1 = platformSeq++;
    const e2 = platformSeq++;
    const e3 = platformSeq++;
    const events = [
      { platformEventId: e1, platformInvoiceId: pid, code: "fr:202", at: "2026-12-14T11:00:00Z" },
      { platformEventId: e2, platformInvoiceId: pid, code: "fr:210", at: "2026-12-14T12:00:00Z", reasonCode: "TX_TVA_ERR", note: "Mauvais taux" },
      { platformEventId: e3, platformInvoiceId: pid, code: "fr:212", at: "2026-12-14T13:00:00Z" },
      { platformEventId: platformSeq++, platformInvoiceId: 999_999_999, code: "fr:202", at: "2026-12-14T11:00:00Z" },
    ];
    expect(await as(A, (tx) => ingestOutgoingEvents(tx, events), "SYSTEM")).toEqual({ inserted: 3 });
    expect(await as(A, (tx) => ingestOutgoingEvents(tx, events), "SYSTEM")).toEqual({ inserted: 0 });
    const view = (await as(A, (tx) => outgoingForInvoices(tx, [inv]))).get(inv)!;
    expect(view.codes).toEqual(["fr:202", "fr:210", "fr:212"]);
    expect(view.lastReason).toEqual({ code: "fr:210", reasonCode: "TX_TVA_ERR", note: "Mauvais taux" });
    expect((await reportsOf(A, inv)).map((r) => r.state)).toEqual(["ENVOYEE"]);
    // B lit les mêmes statuts : aucune de ses factures n'a ce numéro chez la plateforme.
    expect(await as(B, (tx) => ingestOutgoingEvents(tx, events), "SYSTEM")).toEqual({ inserted: 0 });
    expect(await as(B, (tx) => outgoingForInvoices(tx, [inv]))).toEqual(new Map());
  });
});
