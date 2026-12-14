import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withOrgContext, type OrgContext } from "./org-context.js";
import { appDb, ownerDb, seedOrg, type SeededOrg } from "./test-helpers.js";

/*
 * T2.4 étape 2 (ADR-031) — verrous de la migration 0015 : comptes, imports, lignes et pointages isolés par
 * entreprise, dirigeant seulement, ajout seulement (sauf nom et réglages du compte), un pointage vivant par opération.
 */
const owner = ownerDb();
const app = appDb();
let A: SeededOrg;
let B: SeededOrg;

type Role = "ADMIN" | "FIELD" | "SYSTEM";
const ctx = (o: SeededOrg, role: Role = "ADMIN"): OrgContext => ({ orgId: o.orgId, userId: role === "FIELD" ? o.fieldId : o.adminId, role });
const as = <T>(o: SeededOrg, fn: Parameters<typeof withOrgContext<T>>[2], role: Role = "ADMIN") => withOrgContext<T>(app.db, ctx(o, role), fn);
const one = async (o: SeededOrg, q: ReturnType<typeof sql>, role: Role = "ADMIN") => as(o, async (tx) => (await tx.execute<{ id: string }>(q))[0]!.id, role);

const account = (o: SeededOrg) => one(o, sql`insert into bank_accounts (organization_id, name, created_by) values (${o.orgId}, 'Compte pro', ${o.adminId}) returning id`);
const imp = (o: SeededOrg, acc: string, extra: { cancels?: string } = {}) =>
  one(
    o,
    extra.cancels
      ? sql`insert into bank_imports (organization_id, account_id, format, period_start, period_end, line_count, cancels_import_id, created_by)
          values (${o.orgId}, ${acc}, 'CSV', '2026-11-01', '2026-11-30', 0, ${extra.cancels}, ${o.adminId}) returning id`
      : sql`insert into bank_imports (organization_id, account_id, format, period_start, period_end, balance_cents, balance_on, line_count, created_by)
          values (${o.orgId}, ${acc}, 'CSV', '2026-11-01', '2026-11-30', 423118, '2026-11-30', 1, ${o.adminId}) returning id`,
  );
const line = (o: SeededOrg, acc: string, im: string, amount = 45_000) =>
  one(o, sql`insert into bank_lines (organization_id, import_id, account_id, operation_on, label, amount_cents, fingerprint)
    values (${o.orgId}, ${im}, ${acc}, '2026-11-12', 'VIR M HOAREAU', ${amount}, '2026-11-12|45000|VIR M HOAREAU') returning id`);
const ignore = (o: SeededOrg, l: string, cancels: string | null = null) =>
  one(o, sql`insert into bank_matches (organization_id, line_id, kind, cancels_match_id, created_by) values (${o.orgId}, ${l}, 'IGNOREE', ${cancels}, ${o.adminId}) returning id`);
const failMsg = (re: RegExp) => ({ cause: { message: expect.stringMatching(re) } });

beforeAll(async () => {
  A = await seedOrg(owner, "BanqueA");
  B = await seedOrg(owner, "BanqueB");
});
afterAll(async () => {
  await owner.close();
  await app.close();
});

describe("comptes, imports et lignes (migration 0015)", () => {
  it("une entreprise ne lit ni n'écrit la banque de l'autre", async () => {
    const acc = await account(A);
    const im = await imp(A, acc);
    const l = await line(A, acc, im);
    for (const t of ["bank_accounts", "bank_imports", "bank_lines"]) {
      expect(await as(B, async (tx) => (await tx.execute(sql`select 1 from ${sql.identifier(t)}`)).length)).toBe(0);
    }
    await expect(as(B, (tx) => tx.execute(sql`insert into bank_imports (organization_id, account_id, format, period_start, period_end, line_count, created_by)
      values (${A.orgId}, ${acc}, 'CSV', '2026-11-01', '2026-11-30', 0, ${B.adminId})`))).rejects.toThrow();
    // Une ligne de B ne peut pas viser un compte de A.
    const accB = await account(B);
    const imB = await imp(B, accB);
    await expect(as(B, (tx) => tx.execute(sql`insert into bank_lines (organization_id, import_id, account_id, operation_on, label, amount_cents, fingerprint)
      values (${B.orgId}, ${imB}, ${acc}, '2026-11-12', 'X', 100, 'x')`))).rejects.toThrow();
    void l;
  });

  it("le salarié et les tâches de fond ne lisent ni n'écrivent rien", async () => {
    const acc = await account(A);
    for (const role of ["FIELD", "SYSTEM"] as const) {
      expect(await as(A, async (tx) => (await tx.execute(sql`select 1 from bank_accounts`)).length, role)).toBe(0);
      await expect(as(A, (tx) => tx.execute(sql`insert into bank_accounts (organization_id, name, created_by) values (${A.orgId}, 'X', ${A.adminId})`), role)).rejects.toThrow();
    }
    void acc;
  });

  it("compte : seuls le nom et les réglages de lecture se modifient ; rien ne se supprime", async () => {
    const acc = await account(A);
    await as(A, (tx) => tx.execute(sql`update bank_accounts set name = 'Compte courant', csv_mapping = '{"date":0}'::jsonb where id = ${acc}`));
    await expect(as(A, (tx) => tx.execute(sql`update bank_accounts set last4 = '1234' where id = ${acc}`))).rejects.toThrow();
    await expect(owner.db.execute(sql`delete from bank_accounts where id = ${acc}`)).rejects.toMatchObject(failMsg(/ajout seulement|supprim/));
  });

  it("imports et lignes : ni modification ni suppression, même par le propriétaire", async () => {
    const acc = await account(A);
    const im = await imp(A, acc);
    const l = await line(A, acc, im);
    await expect(owner.db.execute(sql`update bank_imports set line_count = 9 where id = ${im}`)).rejects.toMatchObject(failMsg(/ajout seulement/));
    await expect(owner.db.execute(sql`delete from bank_lines where id = ${l}`)).rejects.toMatchObject(failMsg(/ajout seulement/));
  });

  it("retrait d'un import : même compte, une seule fois, jamais le retrait d'un retrait ; pas de ligne sur un retrait", async () => {
    const acc = await account(A);
    const acc2 = await account(A);
    const im = await imp(A, acc);
    await expect(imp(A, acc2, { cancels: im })).rejects.toThrow();
    const w = await imp(A, acc, { cancels: im });
    await expect(imp(A, acc, { cancels: im })).rejects.toThrow();
    await expect(imp(A, acc, { cancels: w })).rejects.toThrow();
    await expect(line(A, acc, w)).rejects.toThrow();
  });

  it("une ligne est sur le compte de son import ; montant non nul", async () => {
    const acc = await account(A);
    const acc2 = await account(A);
    const im = await imp(A, acc);
    await expect(line(A, acc2, im)).rejects.toThrow();
    await expect(line(A, acc, im, 0)).rejects.toThrow();
  });
});

describe("pointages (migration 0015)", () => {
  it("chaque sorte porte ce qu'il lui faut", async () => {
    const acc = await account(A);
    const l = await line(A, acc, await imp(A, acc));
    await expect(one(A, sql`insert into bank_matches (organization_id, line_id, kind, created_by) values (${A.orgId}, ${l}, 'PAIEMENT_CREE', ${A.adminId}) returning id`)).rejects.toThrow();
    await expect(one(A, sql`insert into bank_matches (organization_id, kind, created_by) values (${A.orgId}, 'TVA', ${A.adminId}) returning id`)).rejects.toThrow();
    const tva = await one(A, sql`insert into bank_matches (organization_id, kind, vat_paid_until, created_by) values (${A.orgId}, 'TVA', '2026-10-31', ${A.adminId}) returning id`);
    expect(tva).toBeTruthy();
  });

  it("un seul pointage vivant par opération ; annuler puis repointer ; une annulation reprend le pointage", async () => {
    const acc = await account(A);
    const l = await line(A, acc, await imp(A, acc));
    const m = await ignore(A, l);
    await expect(ignore(A, l)).rejects.toMatchObject(failMsg(/déjà pointée/));
    const c = await ignore(A, l, m);
    await expect(ignore(A, l, m)).rejects.toThrow();
    await expect(ignore(A, l, c)).rejects.toThrow();
    expect(await ignore(A, l)).toBeTruthy();
  });

  it("pointages : isolation, salarié refusé, ajout seulement", async () => {
    const acc = await account(A);
    const l = await line(A, acc, await imp(A, acc));
    const m = await ignore(A, l);
    expect(await as(B, async (tx) => (await tx.execute(sql`select 1 from bank_matches where id = ${m}`)).length)).toBe(0);
    await expect(as(A, (tx) => tx.execute(sql`insert into bank_matches (organization_id, line_id, kind, created_by) values (${A.orgId}, ${l}, 'IGNOREE', ${A.fieldId})`), "FIELD")).rejects.toThrow();
    await expect(owner.db.execute(sql`delete from bank_matches where id = ${m}`)).rejects.toMatchObject(failMsg(/ajout seulement/));
  });
});
