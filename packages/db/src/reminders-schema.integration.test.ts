import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withOrgContext, type OrgContext } from "./org-context.js";
import { appDb, ownerDb, seedIssuedInvoice, seedQuoteReadyOrg, type SeededOrg } from "./test-helpers.js";

/*
 * T2.5 (ADR-035) — verrous de la migration 0021 : relances préparées, arrêts des relances, liste des entreprises
 * à parcourir. Bonne entreprise ET (dirigeant OU tâche de fond) ; ajout seulement ; le salarié ne voit rien.
 */
const owner = ownerDb();
const app = appDb();
let A: SeededOrg;
let B: SeededOrg;
let invA: string;

type Role = "ADMIN" | "FIELD" | "SYSTEM";
const ctx = (o: SeededOrg, role: Role = "ADMIN"): OrgContext => ({ orgId: o.orgId, userId: role === "FIELD" ? o.fieldId : o.adminId, role });
const as = <T>(o: SeededOrg, fn: Parameters<typeof withOrgContext<T>>[2], role: Role = "ADMIN") => withOrgContext<T>(app.db, ctx(o, role), fn);
const one = async (o: SeededOrg, q: ReturnType<typeof sql>, role: Role = "ADMIN") => as(o, async (tx) => (await tx.execute<{ id: string }>(q))[0]!.id, role);
const failMsg = (re: RegExp) => ({ cause: { message: expect.stringMatching(re) } });
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

const action = (o: SeededOrg, role: Role = "SYSTEM") =>
  one(o, sql`insert into pending_actions (organization_id, kind, payload, payload_sha256, source) values (${o.orgId}, 'INVOICE_REMINDER', '{}'::jsonb, ${"b".repeat(64)}, 'relance') returning id`, role);
const reminder = (o: SeededOrg, invoiceId: string, actionId: string, step = 1, role: Role = "SYSTEM") =>
  one(o, sql`insert into invoice_reminders (organization_id, invoice_id, step, action_id, prepared_on) values (${o.orgId}, ${invoiceId}, ${step}, ${actionId}, '2027-01-16') returning id`, role);
const stop = (o: SeededOrg, invoiceId: string, stopped = true, role: Role = "ADMIN") =>
  one(o, sql`insert into invoice_reminder_stops (organization_id, invoice_id, stopped, by) values (${o.orgId}, ${invoiceId}, ${stopped}, ${o.adminId}) returning id`, role);

beforeAll(async () => {
  A = await seedQuoteReadyOrg(owner, "RelA");
  B = await seedQuoteReadyOrg(owner, "RelB");
  invA = (await seedIssuedInvoice(app, A, { issuedOn: day(-40), dueOn: day(-10) })).invoiceId;
});
afterAll(async () => {
  await owner.close();
  await app.close();
});

describe("relances (migration 0021)", () => {
  it("une entreprise ne lit ni n'écrit les relances de l'autre ; le salarié ne lit rien", async () => {
    const r = await reminder(A, invA, await action(A));
    await stop(A, invA);
    for (const t of ["invoice_reminders", "invoice_reminder_stops"]) {
      expect(await as(B, async (tx) => (await tx.execute(sql`select 1 from ${sql.identifier(t)}`)).length)).toBe(0);
      expect(await as(A, async (tx) => (await tx.execute(sql`select 1 from ${sql.identifier(t)}`)).length, "FIELD")).toBe(0);
      expect(await as(A, async (tx) => (await tx.execute(sql`select 1 from ${sql.identifier(t)}`)).length, "SYSTEM")).toBeGreaterThan(0);
    }
    await expect(stop(A, invA, true, "FIELD")).rejects.toThrow();
    // Clés composées : B ne rattache rien à une facture ou une action de A.
    await expect(reminder(B, invA, await action(B))).rejects.toThrow();
    await expect(reminder(B, (await seedIssuedInvoice(app, B)).invoiceId, await action(A))).rejects.toThrow();
    await expect(stop(B, invA)).rejects.toThrow();
    const rls = await owner.db.execute<{ forced: boolean }>(sql`select relforcerowsecurity as forced from pg_class where relname in ('invoice_reminders','invoice_reminder_stops')`);
    expect(rls.map((x) => x.forced)).toEqual([true, true]);
    expect(r).toBeTruthy();
  });

  it("ajout seulement, une relance par action, étape 1 à 3", async () => {
    const act = await action(A);
    const r = await reminder(A, invA, act, 2);
    await expect(reminder(A, invA, act, 3)).rejects.toMatchObject(failMsg(/invoice_reminders_action_uq/));
    await expect(reminder(A, invA, await action(A), 0)).rejects.toMatchObject(failMsg(/invoice_reminders_step/));
    await expect(reminder(A, invA, await action(A), 4)).rejects.toMatchObject(failMsg(/invoice_reminders_step/));
    const s = await stop(A, invA, false);
    await expect(as(A, (tx) => tx.execute(sql`update invoice_reminders set step = 3 where id = ${r}`))).rejects.toThrow();
    await expect(owner.db.execute(sql`update invoice_reminders set step = 3 where id = ${r}`)).rejects.toMatchObject(failMsg(/ajout seulement/));
    await expect(owner.db.execute(sql`delete from invoice_reminders where id = ${r}`)).rejects.toMatchObject(failMsg(/ajout seulement/));
    await expect(owner.db.execute(sql`update invoice_reminder_stops set stopped = true where id = ${s}`)).rejects.toMatchObject(failMsg(/ajout seulement/));
    await expect(owner.db.execute(sql`delete from invoice_reminder_stops where id = ${s}`)).rejects.toMatchObject(failMsg(/ajout seulement/));
  });

  it("nouveaux types : action « relance » et ligne de journal « relance envoyée »", async () => {
    const rows = await owner.db.execute<{ v: string }>(sql`select unnest(enum_range(null::pending_action_kind))::text as v
      union all select unnest(enum_range(null::audit_action))::text`);
    expect(rows.map((r) => r.v)).toEqual(expect.arrayContaining(["INVOICE_REMINDER", "INVOICE_REMINDED"]));
  });

  it("liste des entreprises à parcourir : identifiants seulement, pour la tâche de fond seulement", async () => {
    const ids = await as(A, async (tx) => (await tx.execute<{ id: string }>(sql`select id from reminders_private.orgs_with_open_invoices() as id`)).map((r) => r.id), "SYSTEM");
    expect(ids).toContain(A.orgId);
    // B n'a qu'une facture pas encore échue : pas à parcourir.
    expect(ids).not.toContain(B.orgId);
    const cols = await owner.db.execute<{ t: string }>(sql`select pg_get_function_result('reminders_private.orgs_with_open_invoices()'::regprocedure) as t`);
    expect(cols[0]!.t).toBe("SETOF uuid");
    await expect(as(A, (tx) => tx.execute(sql`select reminders_private.orgs_with_open_invoices()`), "ADMIN")).rejects.toMatchObject(failMsg(/tâche de fond/));
    await expect(as(A, (tx) => tx.execute(sql`select reminders_private.orgs_with_open_invoices()`), "FIELD")).rejects.toMatchObject(failMsg(/tâche de fond/));
  });
});
