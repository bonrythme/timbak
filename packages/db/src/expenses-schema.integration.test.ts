import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withdrawImport } from "./bank.js";
import { withOrgContext, type OrgContext } from "./org-context.js";
import { appDb, ownerDb, seedOrg, type SeededOrg } from "./test-helpers.js";

/*
 * T2.6 étape 2 (ADR-037) — verrous de la migration 0023 : frais saisis, fiches de classement et liens isolés par
 * entreprise, dirigeant seulement, une fiche par frais, un lien par sortie et par document, contraintes par mode.
 */
const owner = ownerDb();
const app = appDb();
let A: SeededOrg;
let B: SeededOrg;

type Role = "ADMIN" | "FIELD" | "SYSTEM";
const ctx = (o: SeededOrg, role: Role = "ADMIN"): OrgContext => ({ orgId: o.orgId, userId: role === "FIELD" ? o.fieldId : o.adminId, role });
const as = <T>(o: SeededOrg, fn: Parameters<typeof withOrgContext<T>>[2], role: Role = "ADMIN") => withOrgContext<T>(app.db, ctx(o, role), fn);
const one = async (o: SeededOrg, q: ReturnType<typeof sql>, role: Role = "ADMIN") => as(o, async (tx) => (await tx.execute<{ id: string }>(q))[0]!.id, role);
const failMsg = (re: RegExp) => ({ cause: { message: expect.stringMatching(re) } });

let seq = 9_000_000;
const account = (o: SeededOrg) => one(o, sql`insert into bank_accounts (organization_id, name, created_by) values (${o.orgId}, 'Compte pro', ${o.adminId}) returning id`);
const imp = (o: SeededOrg, acc: string) =>
  one(o, sql`insert into bank_imports (organization_id, account_id, format, period_start, period_end, line_count, created_by)
    values (${o.orgId}, ${acc}, 'CSV', '2026-12-01', '2026-12-31', 1, ${o.adminId}) returning id`);
const line = (o: SeededOrg, acc: string, im: string, amount = -24_000) =>
  one(o, sql`insert into bank_lines (organization_id, import_id, account_id, operation_on, label, amount_cents, fingerprint)
    values (${o.orgId}, ${im}, ${acc}, '2026-12-05', 'PRLV POINT P', ${amount}, ${"f" + seq++}) returning id`);
const received = (o: SeededOrg) =>
  one(o, sql`insert into received_invoices (organization_id, platform_invoice_id, received_at, is_credit_note, seller_name, number, total_ttc_cents, amounts_to_check, state, state_changed_at)
    values (${o.orgId}, ${seq++}, now(), false, 'Point P', 'F-88213', 24000, false, 'A_REGARDER', now()) returning id`);
const entry = (o: SeededOrg, role: Role = "ADMIN") =>
  one(o, sql`insert into expense_entries (organization_id, spent_on, supplier, label, amount_ttc_cents, created_by)
    values (${o.orgId}, '2026-12-04', 'Station Total', 'Plein', 6240, ${o.adminId}) returning id`, role);
const classify = (o: SeededOrg, cols: Record<string, unknown>, role: Role = "ADMIN") => {
  const base: Record<string, unknown> = { organization_id: o.orgId, category: "VEHICULE", suggested_by: "AUCUN", updated_by: o.adminId, ...cols };
  const keys = Object.keys(base);
  return one(o, sql`insert into expense_classifications (${sql.raw(keys.join(", "))}) values (${sql.join(keys.map((k) => sql`${base[k]}`), sql`, `)}) returning id`, role);
};
const link = (o: SeededOrg, bank: string, doc: { received?: string; entry?: string }) =>
  one(o, sql`insert into expense_links (organization_id, bank_line_id, received_invoice_id, expense_entry_id, created_by)
    values (${o.orgId}, ${bank}, ${doc.received ?? null}, ${doc.entry ?? null}, ${o.adminId}) returning id`);

beforeAll(async () => {
  A = await seedOrg(owner, "FraisA");
  B = await seedOrg(owner, "FraisB");
});
afterAll(async () => {
  await owner.close();
  await app.close();
});

describe("mes frais (migration 0023)", () => {
  it("une entreprise ne lit ni n'écrit les frais de l'autre ; ni clé ni fiche vers les données de l'autre", async () => {
    const acc = await account(A);
    const l = await line(A, acc, await imp(A, acc));
    const e = await entry(A);
    await classify(A, { source: "SAISIE", expense_entry_id: e, vat_mode: "INCONNUE" });
    await link(A, l, { entry: e });
    for (const t of ["expense_entries", "expense_classifications", "expense_links"]) {
      expect(await as(B, async (tx) => (await tx.execute(sql`select 1 from ${sql.identifier(t)}`)).length)).toBe(0);
      expect(await as(A, async (tx) => (await tx.execute(sql`select 1 from ${sql.identifier(t)}`)).length)).toBeGreaterThan(0);
      const rls = await owner.db.execute<{ forced: boolean }>(sql`select relforcerowsecurity as forced from pg_class where relname = ${t}`);
      expect(rls[0]!.forced).toBe(true);
    }
    // B ne classe ni ne relie une sortie, une facture ou une saisie de A (clés composées).
    await expect(classify(B, { source: "BANQUE", bank_line_id: l, vat_mode: "SANS_TVA" })).rejects.toThrow();
    await expect(classify(B, { source: "SAISIE", expense_entry_id: e })).rejects.toThrow();
    await expect(link(B, l, { entry: e })).rejects.toThrow();
    await as(B, (tx) => tx.execute(sql`update expense_entries set deleted_at = now() where id = ${e}`));
    expect((await owner.db.execute<{ d: Date | null }>(sql`select deleted_at as d from expense_entries where id = ${e}`))[0]!.d).toBeNull();
    // Une saisie ne se réécrit pas : seule la suppression douce est permise.
    await expect(as(A, (tx) => tx.execute(sql`update expense_entries set supplier = 'X' where id = ${e}`))).rejects.toThrow();
  });

  it("le salarié et les tâches de fond ne lisent ni n'écrivent rien", async () => {
    await entry(A);
    for (const role of ["FIELD", "SYSTEM"] as const) {
      for (const t of ["expense_entries", "expense_classifications", "expense_links"]) {
        expect(await as(A, async (tx) => (await tx.execute(sql`select 1 from ${sql.identifier(t)}`)).length, role)).toBe(0);
      }
      await expect(entry(A, role)).rejects.toThrow();
    }
  });

  it("une fiche par frais, le bon identifiant selon la source, motif seulement pour « pas un frais »", async () => {
    const acc = await account(A);
    const l = await line(A, acc, await imp(A, acc));
    await expect(classify(A, { source: "BANQUE", expense_entry_id: await entry(A) })).rejects.toMatchObject(failMsg(/expense_classifications_source/));
    await expect(classify(A, { source: "BANQUE", bank_line_id: l, category: "PAS_UN_FRAIS" })).rejects.toMatchObject(failMsg(/expense_classifications_reason/));
    await expect(classify(A, { source: "BANQUE", bank_line_id: l, not_expense_reason: "AUTRE" })).rejects.toMatchObject(failMsg(/expense_classifications_reason/));
    await classify(A, { source: "BANQUE", bank_line_id: l, category: "PAS_UN_FRAIS", not_expense_reason: "REMUNERATION_PERSO" });
    await expect(classify(A, { source: "BANQUE", bank_line_id: l })).rejects.toMatchObject(failMsg(/expense_classifications_bank_uq/));
  });

  it("TVA : FACTURE seulement pour une facture reçue, taux et montant selon le mode", async () => {
    const acc = await account(A);
    const im = await imp(A, acc);
    await expect(classify(A, { source: "BANQUE", bank_line_id: await line(A, acc, im), vat_mode: "FACTURE" })).rejects.toMatchObject(failMsg(/expense_classifications_vat/));
    await expect(classify(A, { source: "SAISIE", expense_entry_id: await entry(A), vat_mode: "FACTURE" })).rejects.toMatchObject(failMsg(/expense_classifications_vat/));
    await expect(classify(A, { source: "BANQUE", bank_line_id: await line(A, acc, im), vat_mode: "TAUX" })).rejects.toMatchObject(failMsg(/expense_classifications_vat/));
    await expect(classify(A, { source: "BANQUE", bank_line_id: await line(A, acc, im), vat_mode: "SANS_TVA", vat_rate_bp: 2000 })).rejects.toMatchObject(failMsg(/expense_classifications_vat/));
    await expect(classify(A, { source: "BANQUE", bank_line_id: await line(A, acc, im), vat_mode: "MONTANT" })).rejects.toMatchObject(failMsg(/expense_classifications_vat/));
    await classify(A, { source: "BANQUE", bank_line_id: await line(A, acc, im), vat_mode: "TAUX", vat_rate_bp: 2000 });
    await classify(A, { source: "BANQUE", bank_line_id: await line(A, acc, im), vat_mode: "MONTANT", vat_cents: 1040 });
    await classify(A, { source: "RECUE", received_invoice_id: await received(A), category: "MATERIAUX", vat_mode: "FACTURE" });
  });

  it("montants saisis : facture reçue seulement, HT jamais au-dessus du TTC", async () => {
    await expect(classify(A, { source: "SAISIE", expense_entry_id: await entry(A), amount_ttc_cents: 100 })).rejects.toMatchObject(failMsg(/expense_classifications_amounts/));
    await expect(classify(A, { source: "RECUE", received_invoice_id: await received(A), amount_ttc_cents: 1000, amount_ht_cents: 1200 })).rejects.toMatchObject(failMsg(/expense_classifications_amounts/));
    await expect(classify(A, { source: "RECUE", received_invoice_id: await received(A), amount_ht_cents: 1000 })).rejects.toMatchObject(failMsg(/expense_classifications_amounts/));
    await classify(A, { source: "RECUE", received_invoice_id: await received(A), amount_ttc_cents: 1200, amount_ht_cents: 1000, vat_mode: "FACTURE" });
  });

  it("un lien par sortie et par document, un seul document par lien", async () => {
    const acc = await account(A);
    const im = await imp(A, acc);
    const l1 = await line(A, acc, im);
    const l2 = await line(A, acc, im);
    const r = await received(A);
    await expect(link(A, l1, {})).rejects.toMatchObject(failMsg(/expense_links_one_doc/));
    await expect(link(A, l1, { received: r, entry: await entry(A) })).rejects.toMatchObject(failMsg(/expense_links_one_doc/));
    await link(A, l1, { received: r });
    await expect(link(A, l2, { received: r })).rejects.toMatchObject(failMsg(/expense_links_received_uq/));
    await expect(link(A, l1, { entry: await entry(A) })).rejects.toMatchObject(failMsg(/expense_links_bank_uq/));
  });

  it("retirer un import : refusé si une ligne est reliée, permis si elle est seulement classée", async () => {
    const acc = await account(A);
    const im1 = await imp(A, acc);
    const l1 = await line(A, acc, im1);
    await link(A, l1, { received: await received(A) });
    expect(await as(A, (tx) => withdrawImport(tx, im1, A.adminId))).toBe("LIGNES_RELIEES");
    const im2 = await imp(A, acc);
    const l2 = await line(A, acc, im2);
    await classify(A, { source: "BANQUE", bank_line_id: l2, vat_mode: "SANS_TVA" });
    expect(await as(A, (tx) => withdrawImport(tx, im2, A.adminId))).toBe("OK");
  });
});
