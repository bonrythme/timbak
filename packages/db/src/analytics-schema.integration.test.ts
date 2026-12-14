import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withOrgContext, type OrgContext } from "./org-context.js";
import { appDb, ownerDb, seedIssuedInvoice, seedQuoteReadyOrg, type SeededOrg } from "./test-helpers.js";

/*
 * T2.6 étape 1 (ADR-036) — verrous de la migration 0022 : prix d'achat figé sur les lignes de facture, constats de
 * l'assistant (dirigeant seul, ajout seulement, essai puis fin).
 */
const owner = ownerDb();
const app = appDb();
let A: SeededOrg;
let B: SeededOrg;

type Role = "ADMIN" | "FIELD" | "SYSTEM";
const ctx = (o: SeededOrg, role: Role = "ADMIN"): OrgContext => ({ orgId: o.orgId, userId: role === "FIELD" ? o.fieldId : o.adminId, role });
const as = <T>(o: SeededOrg, fn: Parameters<typeof withOrgContext<T>>[2], role: Role = "ADMIN") => withOrgContext<T>(app.db, ctx(o, role), fn);
const failMsg = (re: RegExp) => ({ cause: { message: expect.stringMatching(re) } });
const SHA = "c".repeat(64);

const attempt = (o: SeededOrg, role: Role = "ADMIN", by = o.adminId) =>
  as(o, async (tx) => (await tx.execute<{ id: string }>(sql`insert into activity_insights (organization_id, period_start, period_end, figures_sha256, outcome, created_by)
    values (${o.orgId}, '2026-12-01', '2026-12-31', ${SHA}, 'EN_COURS', ${by}) returning id`))[0]!.id, role);
const finish = (o: SeededOrg, attemptId: string | null, outcome: string, insights: object | null, role: Role = "ADMIN") =>
  as(o, async (tx) => (await tx.execute<{ id: string }>(sql`insert into activity_insights (organization_id, period_start, period_end, figures_sha256, outcome, attempt_id, insights, model, created_by)
    values (${o.orgId}, '2026-12-01', '2026-12-31', ${SHA}, ${outcome}, ${attemptId}, ${insights === null ? null : JSON.stringify(insights)}::jsonb, 'mistral-small-latest', ${o.adminId}) returning id`))[0]!.id, role);
const OK = { insights: [{ title: "Tout va bien", observation: "Vos ventes sont stables.", severity: "ok" }] };

beforeAll(async () => {
  A = await seedQuoteReadyOrg(owner, "AnaA");
  B = await seedQuoteReadyOrg(owner, "AnaB");
});
afterAll(async () => {
  await owner.close();
  await app.close();
});

describe("analyse d'activité (migration 0022)", () => {
  it("constats : une entreprise ne lit ni n'écrit ceux de l'autre ; le salarié et la tâche de fond ne voient rien", async () => {
    const a = await attempt(A);
    await finish(A, a, "OK", OK);
    expect(await as(B, async (tx) => (await tx.execute(sql`select 1 from activity_insights`)).length)).toBe(0);
    expect(await as(A, async (tx) => (await tx.execute(sql`select 1 from activity_insights`)).length, "FIELD")).toBe(0);
    expect(await as(A, async (tx) => (await tx.execute(sql`select 1 from activity_insights`)).length, "SYSTEM")).toBe(0);
    expect(await as(A, async (tx) => (await tx.execute(sql`select 1 from activity_insights`)).length)).toBe(2);
    await expect(attempt(A, "FIELD")).rejects.toThrow();
    await expect(attempt(A, "SYSTEM")).rejects.toThrow();
    // Clés composées : B ne rattache rien à un essai ou un dirigeant de A.
    await expect(finish(B, a, "REJETE", null)).rejects.toThrow();
    await expect(attempt(B, "ADMIN", A.adminId)).rejects.toThrow();
    const rls = await owner.db.execute<{ forced: boolean }>(sql`select relforcerowsecurity as forced from pg_class where relname = 'activity_insights'`);
    expect(rls[0]!.forced).toBe(true);
  });

  it("essai puis une seule fin ; constats seulement si OK ; ajout seulement", async () => {
    const a = await attempt(A);
    await expect(finish(A, null, "OK", OK)).rejects.toMatchObject(failMsg(/activity_insights_outcome/));
    await expect(finish(A, a, "OK", null)).rejects.toMatchObject(failMsg(/activity_insights_outcome/));
    await expect(finish(A, a, "REJETE", OK)).rejects.toMatchObject(failMsg(/activity_insights_outcome/));
    await expect(finish(A, a, "BIDON", null)).rejects.toThrow();
    const f = await finish(A, a, "REJETE", null);
    await expect(finish(A, a, "ECHEC", null)).rejects.toMatchObject(failMsg(/activity_insights_attempt_uq/));
    await expect(as(A, (tx) => tx.execute(sql`update activity_insights set outcome = 'OK' where id = ${f}`))).rejects.toThrow();
    await expect(owner.db.execute(sql`update activity_insights set figures_sha256 = ${"d".repeat(64)} where id = ${f}`)).rejects.toMatchObject(failMsg(/ajout seulement/));
    await expect(owner.db.execute(sql`delete from activity_insights where id = ${f}`)).rejects.toMatchObject(failMsg(/ajout seulement/));
  });

  it("lignes de facture : prix d'achat seulement si figé, bornes, gel après émission", async () => {
    const inv = await seedIssuedInvoice(app, A);
    const lineId = await as(A, async (tx) => (await tx.execute<{ id: string }>(sql`select id from invoice_lines where invoice_id = ${inv.invoiceId}`))[0]!.id);
    const cols = await owner.db.execute<{ cost_frozen: boolean; purchase_price_ht_cents: number | null }>(
      sql`select cost_frozen, purchase_price_ht_cents from invoice_lines where id = ${lineId}`,
    );
    expect(cols[0]).toEqual({ cost_frozen: false, purchase_price_ht_cents: null });
    await expect(as(A, (tx) => tx.execute(sql`update invoice_lines set cost_frozen = true where id = ${lineId}`))).rejects.toMatchObject(failMsg(/émise ne se modifie pas/));
    await expect(as(A, (tx) => tx.execute(sql`update invoice_lines set purchase_price_ht_cents = 100, cost_frozen = true where id = ${lineId}`))).rejects.toMatchObject(failMsg(/émise ne se modifie pas/));
    // Sur un brouillon : prix sans gel refusé, bornes vérifiées.
    const draft = await as(A, async (tx) => {
      const id = (await tx.execute<{ id: string }>(sql`insert into invoices (organization_id, kind, client_id, payment_days, created_by)
        values (${A.orgId}, 'FACTURE', ${inv.clientId}, 30, ${A.adminId}) returning id`))[0]!.id;
      return (await tx.execute<{ id: string }>(sql`insert into invoice_lines (organization_id, invoice_id, position, label, unit, qty_milli, unit_price_cents, vat_category, nature)
        values (${A.orgId}, ${id}, 0, 'Pose', 'HEURE', 1000, 9000, 'NORMAL', 'SERVICE') returning id`))[0]!.id;
    });
    const set = (price: number | null, frozen: boolean) => as(A, (tx) => tx.execute(sql`update invoice_lines set purchase_price_ht_cents = ${price}, cost_frozen = ${frozen} where id = ${draft}`));
    await expect(set(100, false)).rejects.toMatchObject(failMsg(/invoice_lines_cost/));
    await expect(set(-1, true)).rejects.toMatchObject(failMsg(/invoice_lines_cost/));
    await expect(set(100_000_001, true)).rejects.toMatchObject(failMsg(/invoice_lines_cost/));
    await set(0, true);
    await set(null, true);
    await set(100_000_000, true);
  });
});
