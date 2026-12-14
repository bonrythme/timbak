import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withOrgContext, type OrgContext } from "./org-context.js";
import { appDb, countAs, ownerDb, seedQuoteReadyOrg, seedSignedQuote, type SeededOrg } from "./test-helpers.js";

/*
 * T2.3 étape 2 (ADR-029) — verrous de la migration 0013 : facture d'acompte rattachée à un devis et numérotée en
 * série F, déductions du solde figées, isolation entre entreprises et salarié sans accès.
 */
const owner = ownerDb();
const app = appDb();
let A: SeededOrg;
let B: SeededOrg;

const ctx = (o: SeededOrg, role: "ADMIN" | "FIELD" | "SYSTEM" = "ADMIN"): OrgContext => ({ orgId: o.orgId, userId: role === "FIELD" ? o.fieldId : o.adminId, role });
const as = <T>(o: SeededOrg, fn: Parameters<typeof withOrgContext<T>>[2], role: "ADMIN" | "FIELD" | "SYSTEM" = "ADMIN") => withOrgContext<T>(app.db, ctx(o, role), fn);
const PDF = Buffer.from("%PDF-1.7 ".padEnd(200, "x"));
const HASH = "a".repeat(64);
const SNAP = sql`'{"x":1}'::jsonb`;

async function deposit(o: SeededOrg, opts: { quote?: string | null; mode?: string | null; value?: number | null } = {}): Promise<string> {
  const q = opts.quote === undefined ? (await seedSignedQuote(app, o)).quoteId : opts.quote;
  const c = await owner.db.execute<{ id: string }>(sql`select client_id as id from quotes where id = ${q}`);
  return as(o, async (tx) => {
    const r = await tx.execute<{ id: string }>(sql`insert into invoices (organization_id, kind, client_id, quote_id, deposit_mode, deposit_value, payment_days, operation_date, created_by)
      values (${o.orgId}, 'ACOMPTE', ${c[0]?.id ?? null}, ${q}, ${opts.mode === undefined ? "DEVIS" : opts.mode}, ${opts.value ?? null}, 30, '2026-12-14', ${o.adminId}) returning id`);
    const id = r[0]!.id;
    await tx.execute(sql`insert into invoice_lines (organization_id, invoice_id, position, label, unit, qty_milli, unit_price_cents, vat_category, nature)
      values (${o.orgId}, ${id}, 0, 'Acompte', 'FORFAIT', 1000, 4725, 'NORMAL', 'BIEN')`);
    return id;
  });
}

/** Émission minimale faite comme le serveur, dans la série demandée. */
async function issue(o: SeededOrg, id: string, series: "F" | "A" = "F"): Promise<string> {
  return as(o, async (tx) => {
    const c = await tx.execute<{ seq: number }>(sql`insert into invoice_counters (organization_id, series, year, last_seq) values (${o.orgId}, ${series}, 2026, 1)
      on conflict (organization_id, series, year) do update set last_seq = invoice_counters.last_seq + 1 returning last_seq as seq`);
    const seq = c[0]!.seq;
    const number = `${series}-2026-${String(seq).padStart(4, "0")}`;
    await tx.execute(sql`update invoice_lines set vat_bp = 2000, line_total_cents = 4725 where invoice_id = ${id}`);
    await tx.execute(sql`insert into invoice_documents (organization_id, invoice_id, pdf, sha256) values (${o.orgId}, ${id}, ${PDF}, ${HASH})`);
    await tx.execute(sql`update invoices set status = 'EMISE', series = ${series}, year = 2026, seq = ${seq}, number = ${number}, issued_on = '2026-12-14',
      due_on = '2027-01-13', operation_nature = 'BIENS', charges_vat = true, total_ht_cents = 4725, total_vat_cents = 945, total_ttc_cents = 5670,
      company_snapshot = ${SNAP}, client_snapshot = ${SNAP}, mentions_snapshot = ${SNAP}, issued_by = ${o.adminId}, issued_at = now(), updated_at = now()
      where id = ${id}`);
    return number;
  });
}

/** Facture de solde brouillon (une ligne) pour le même devis que l'acompte. */
async function balanceDraft(o: SeededOrg, depositId: string): Promise<string> {
  const d = await owner.db.execute<{ quote_id: string; client_id: string }>(sql`select quote_id, client_id from invoices where id = ${depositId}`);
  return as(o, async (tx) => {
    const r = await tx.execute<{ id: string }>(sql`insert into invoices (organization_id, kind, client_id, quote_id, payment_days, operation_date, created_by)
      values (${o.orgId}, 'FACTURE', ${d[0]!.client_id}, ${d[0]!.quote_id}, 30, '2026-12-14', ${o.adminId}) returning id`);
    return r[0]!.id;
  });
}

const deduct = (o: SeededOrg, invoiceId: string, depositId: string, number: string, base = 4725, vat = 945) =>
  as(o, (tx) =>
    tx.execute<{ id: string }>(sql`insert into invoice_deposit_deductions (organization_id, invoice_id, deposit_invoice_id, deposit_number, deposit_issued_on, vat_bp, base_cents, vat_cents)
      values (${o.orgId}, ${invoiceId}, ${depositId}, ${number}, '2026-12-14', 2000, ${base}, ${vat}) returning id`),
  );

beforeAll(async () => {
  A = await seedQuoteReadyOrg(owner, "AcompteA");
  B = await seedQuoteReadyOrg(owner, "AcompteB");
});
afterAll(async () => {
  await owner.close();
  await app.close();
});

describe("facture d'acompte (migration 0013)", () => {
  it("toujours rattachée à un devis", async () => {
    await expect(deposit(A, { quote: null })).rejects.toThrow();
  });

  it("porte son mode, avec une valeur cohérente ; une facture ordinaire n'en porte pas", async () => {
    await expect(deposit(A, { mode: null })).rejects.toThrow();
    await expect(deposit(A, { mode: "DEVIS", value: 10 })).rejects.toThrow();
    await expect(deposit(A, { mode: "POURCENTAGE", value: 10_001 })).rejects.toThrow();
    await expect(deposit(A, { mode: "POURCENTAGE", value: 3000 })).resolves.toBeDefined();
    await expect(deposit(A, { mode: "MONTANT", value: 5670 })).resolves.toBeDefined();
    await expect(
      as(A, (tx) => tx.execute(sql`insert into invoices (organization_id, kind, deposit_mode, payment_days, created_by) values (${A.orgId}, 'FACTURE', 'DEVIS', 30, ${A.adminId})`)),
    ).rejects.toThrow();
  });

  it("émise en série F, jamais en série A", async () => {
    await expect(issue(A, await deposit(A), "A")).rejects.toThrow();
    expect(await issue(A, await deposit(A), "F")).toMatch(/^F-2026-\d{4}$/);
  });

  it("se paie comme une facture", async () => {
    const id = await deposit(A);
    await issue(A, id);
    await expect(
      as(A, (tx) => tx.execute(sql`insert into invoice_payments (organization_id, invoice_id, paid_on, method, amount_cents, created_by) values (${A.orgId}, ${id}, '2026-12-14', 'CHEQUE', 5670, ${A.adminId})`)),
    ).resolves.toBeDefined();
  });
});

describe("déductions d'acomptes", () => {
  it("écrites tant que le solde est un brouillon, puis figées même pour le propriétaire", async () => {
    const dep = await deposit(A);
    const number = await issue(A, dep);
    const bal = await balanceDraft(A, dep);
    const r = await deduct(A, bal, dep, number);
    const id = r[0]!.id;
    await expect(owner.db.execute(sql.raw(`update invoice_deposit_deductions set base_cents = 1 where id = '${id}'`))).rejects.toThrow();
    await expect(owner.db.execute(sql.raw(`delete from invoice_deposit_deductions where id = '${id}'`))).rejects.toThrow();
    await expect(owner.db.execute(sql.raw(`truncate invoice_deposit_deductions`))).rejects.toThrow();
  });

  it("refusées sur une facture déjà émise", async () => {
    const dep = await deposit(A);
    const number = await issue(A, dep);
    const other = await deposit(A);
    await issue(A, other);
    await expect(deduct(A, other, dep, number)).rejects.toThrow();
  });

  it("seulement d'une facture d'acompte émise", async () => {
    const dep = await deposit(A);
    const bal = await balanceDraft(A, dep);
    await expect(deduct(A, bal, dep, "F-2026-0999")).rejects.toThrow();
  });
});

describe("isolation et rôles", () => {
  it("A ne voit rien de B, le salarié ne voit rien", async () => {
    const dep = await deposit(B);
    const number = await issue(B, dep);
    const bal = await balanceDraft(B, dep);
    await deduct(B, bal, dep, number);
    for (const t of ["invoices", "invoice_deposit_deductions"]) {
      const seenByA = await as(A, (tx) => tx.execute<{ n: string }>(sql.raw(`select count(*)::text as n from ${t} where organization_id = '${B.orgId}'`)));
      expect(Number(seenByA[0]!.n), t).toBe(0);
      const seenByField = await as(B, (tx) => tx.execute<{ n: string }>(sql.raw(`select count(*)::text as n from ${t}`)), "FIELD");
      expect(Number(seenByField[0]!.n), t).toBe(0);
    }
    expect(await countAs(owner, "invoice_deposit_deductions", `organization_id = '${B.orgId}'`)).toBeGreaterThan(0);
  });

  it("A ne peut pas déduire un acompte de B", async () => {
    const depB = await deposit(B);
    const numberB = await issue(B, depB);
    const depA = await deposit(A);
    const balA = await balanceDraft(A, depA);
    await expect(deduct(A, balA, depB, numberB)).rejects.toThrow();
  });

  it("le salarié ne peut rien écrire", async () => {
    const dep = await deposit(A);
    const number = await issue(A, dep);
    const bal = await balanceDraft(A, dep);
    await expect(
      as(A, (tx) =>
        tx.execute(sql`insert into invoice_deposit_deductions (organization_id, invoice_id, deposit_invoice_id, deposit_number, deposit_issued_on, vat_bp, base_cents, vat_cents)
          values (${A.orgId}, ${bal}, ${dep}, ${number}, '2026-12-14', 2000, 1, 1)`), "FIELD"),
    ).rejects.toThrow();
  });
});
