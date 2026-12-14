import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withOrgContext, type OrgContext } from "./org-context.js";
import { appDb, ownerDb, seedQuoteReadyOrg, type SeededOrg } from "./test-helpers.js";

/*
 * T2.4 étape 3c (ADR-034) — verrous de la migration 0020 : déclarations envoyées à la plateforme, opérations
 * rattachées, suivi lu sur la plateforme, réglage « TVA chaque mois / trimestre », pays du client, taux d'une recette.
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
const PAYLOAD = sql`'[{"date":"2027-09-01","category_code":"TPS1"}]'::jsonb`;
const DAYS = sql`'["2027-09-01"]'::jsonb`;
let platformSeq = 5_000 + Math.floor(Math.random() * 1_000_000);

const report = (o: SeededOrg, role: Role = "ADMIN") =>
  one(o, sql`insert into einvoice_reports (organization_id, kind, state, payload, days) values (${o.orgId}, 'TRANSACTIONS', 'EN_ATTENTE', ${PAYLOAD}, ${DAYS}) returning id`, role);
const item = (o: SeededOrg, reportId: string, sourceId: string, role: Role = "ADMIN", kind = "TRANSACTIONS", source = "FACTURE") =>
  one(
    o,
    sql`insert into einvoice_report_items (organization_id, report_id, kind, source, source_id, day) values (${o.orgId}, ${reportId}, ${kind}::einvoice_report_kind, ${source}::einvoice_report_source, ${sourceId}, '2027-09-01') returning id`,
    role,
  );
const payReport = (o: SeededOrg) =>
  one(o, sql`insert into einvoice_reports (organization_id, kind, state, payload, days) values (${o.orgId}, 'PAIEMENTS', 'EN_ATTENTE', ${PAYLOAD}, ${DAYS}) returning id`);
const platform = (o: SeededOrg, id = platformSeq++) =>
  one(o, sql`insert into einvoice_platform_reportings (organization_id, platform_id, kind, start_period, end_period, last_status, status_at)
    values (${o.orgId}, ${id}, 'TRANSACTIONS', '2027-09-01', '2027-09-10', 'ppf:ereporting', now()) returning id`, "SYSTEM");
const uuid = () => crypto.randomUUID();
const setState = (o: SeededOrg, id: string, set: ReturnType<typeof sql>, role: Role = "SYSTEM") => as(o, (tx) => tx.execute(sql`update einvoice_reports set ${set} where id = ${id}`), role);

beforeAll(async () => {
  A = await seedQuoteReadyOrg(owner, "DeclA");
  B = await seedQuoteReadyOrg(owner, "DeclB");
});
afterAll(async () => {
  await owner.close();
  await app.close();
});

describe("déclarations (migration 0020)", () => {
  it("une entreprise ne lit ni n'écrit les données de l'autre ; le salarié ne lit rien", async () => {
    const r = await report(A);
    await item(A, r, uuid());
    await platform(A);
    for (const t of ["einvoice_reports", "einvoice_report_items", "einvoice_platform_reportings"]) {
      expect(await as(B, async (tx) => (await tx.execute(sql`select 1 from ${sql.identifier(t)}`)).length)).toBe(0);
      expect(await as(A, async (tx) => (await tx.execute(sql`select 1 from ${sql.identifier(t)}`)).length, "FIELD")).toBe(0);
      expect(await as(A, async (tx) => (await tx.execute(sql`select 1 from ${sql.identifier(t)}`)).length, "SYSTEM")).toBeGreaterThan(0);
    }
    await expect(report(A, "FIELD")).rejects.toThrow();
    // Clé composée : B ne rattache rien à une déclaration de A.
    await expect(item(B, r, uuid())).rejects.toThrow();
    const rls = await owner.db.execute<{ forced: boolean }>(sql`select relforcerowsecurity as forced from pg_class where relname in ('einvoice_reports','einvoice_report_items','einvoice_platform_reportings')`);
    expect(rls.map((x) => x.forced)).toEqual([true, true, true]);
  });

  it("une opération n'est rattachée qu'une fois, et pour toujours", async () => {
    const r = await report(A);
    const src = uuid();
    const it1 = await item(A, r, src);
    await expect(item(A, await report(A), src)).rejects.toMatchObject(failMsg(/einvoice_report_items_source_uq/));
    // Une recette sans facture part une fois comme vente et une fois comme encaissement, jamais deux fois dans la même sorte.
    const rec = uuid();
    await item(A, r, rec, "ADMIN", "TRANSACTIONS", "RECETTE");
    const p = await payReport(A);
    await item(A, p, rec, "ADMIN", "PAIEMENTS", "RECETTE");
    await expect(item(A, await payReport(A), rec, "ADMIN", "PAIEMENTS", "RECETTE")).rejects.toMatchObject(failMsg(/einvoice_report_items_source_uq/));
    // La sorte de l'élément est celle de son envoi.
    await expect(item(A, r, uuid(), "ADMIN", "PAIEMENTS", "PAIEMENT")).rejects.toMatchObject(failMsg(/einvoice_report_items_report_same_org_fk/));
    await expect(owner.db.execute(sql`update einvoice_report_items set day = '2027-09-02' where id = ${it1}`)).rejects.toMatchObject(failMsg(/ajout seulement/));
    await expect(owner.db.execute(sql`delete from einvoice_report_items where id = ${it1}`)).rejects.toMatchObject(failMsg(/ajout seulement/));
  });

  it("contenu figé, passages gardés, jamais de suppression", async () => {
    const r = await report(A);
    await expect(as(A, (tx) => tx.execute(sql`update einvoice_reports set payload = '[{"x":2}]'::jsonb where id = ${r}`))).rejects.toMatchObject(failMsg(/permission denied/));
    await expect(owner.db.execute(sql`update einvoice_reports set payload = '[{"x":2}]'::jsonb where id = ${r}`)).rejects.toMatchObject(failMsg(/figée/));
    await expect(owner.db.execute(sql`delete from einvoice_reports where id = ${r}`)).rejects.toMatchObject(failMsg(/ajout seulement/));
    await expect(setState(A, r, sql`state = 'ENVOYE', platform_ids = '[1]'::jsonb`)).rejects.toMatchObject(failMsg(/Passage interdit/));
    await setState(A, r, sql`state = 'INCERTAIN', attempts = 1, claimed_at = now()`);
    await setState(A, r, sql`state = 'REFUSE', failure = 'Refusé par la plateforme', settled_at = now()`);
    await setState(A, r, sql`state = 'EN_ATTENTE', failure = null, settled_at = null`, "ADMIN");
    await expect(setState(A, r, sql`attempts = 0`)).rejects.toMatchObject(failMsg(/en baisse/));
    await setState(A, r, sql`state = 'INCERTAIN', attempts = 2, claimed_at = now()`);
    await setState(A, r, sql`state = 'ENVOYE', platform_ids = '[11, 12]'::jsonb, settled_at = now()`);
    await expect(setState(A, r, sql`state = 'EN_ATTENTE', platform_ids = null`)).rejects.toMatchObject(failMsg(/Passage interdit/));
    await expect(setState(A, r, sql`settled_at = now()`)).rejects.toMatchObject(failMsg(/figée/));
    // Identifiants plateforme seulement une fois envoyé ; raison seulement si refusé.
    await expect(
      one(A, sql`insert into einvoice_reports (organization_id, kind, state, payload, days, platform_ids) values (${A.orgId}, 'PAIEMENTS', 'EN_ATTENTE', ${PAYLOAD}, ${DAYS}, '[1]'::jsonb) returning id`),
    ).rejects.toThrow();
    await expect(
      one(A, sql`insert into einvoice_reports (organization_id, kind, state, payload, days, failure) values (${A.orgId}, 'PAIEMENTS', 'EN_ATTENTE', ${PAYLOAD}, ${DAYS}, 'non') returning id`),
    ).rejects.toThrow();
    await expect(
      one(A, sql`insert into einvoice_reports (organization_id, kind, state, payload, days) values (${A.orgId}, 'PAIEMENTS', 'EN_ATTENTE', '[]'::jsonb, ${DAYS}) returning id`),
    ).rejects.toThrow();
  });

  it("suivi plateforme : un par identifiant, seul le statut avance", async () => {
    const pid = platformSeq++;
    const p = await platform(A, pid);
    await expect(platform(A, pid)).rejects.toMatchObject(failMsg(/einvoice_platform_reportings_platform_uq/));
    await as(A, (tx) => tx.execute(sql`update einvoice_platform_reportings set last_status = 'ppf:ereporting-ack', status_at = now() where id = ${p}`), "SYSTEM");
    await expect(owner.db.execute(sql`update einvoice_platform_reportings set end_period = '2027-09-20' where id = ${p}`)).rejects.toMatchObject(failMsg(/figée/));
    await expect(owner.db.execute(sql`delete from einvoice_platform_reportings where id = ${p}`)).rejects.toMatchObject(failMsg(/ajout seulement/));
    await expect(as(A, (tx) => tx.execute(sql`update einvoice_platform_reportings set last_status = 'pas un statut' where id = ${p}`), "SYSTEM")).rejects.toThrow();
  });

  it("branchement : les 3 nouvelles colonnes bougent, la garde tient toujours", async () => {
    const siren = String(200_000_000 + Math.floor(Math.random() * 99_999_999));
    const c = await one(
      A,
      sql`insert into einvoice_connections (organization_id, siren, env, token_ciphertext, state, activated_at, connected_by, connected_at)
        values (${A.orgId}, ${siren}, 'SANDBOX', decode(repeat('ab', 40), 'hex'), 'ACTIF', now(), ${A.adminId}, now()) returning id`,
    ).catch(async () => (await owner.db.execute<{ id: string }>(sql`select id from einvoice_connections where organization_id = ${A.orgId}`))[0]!.id);
    await as(A, (tx) => tx.execute(sql`update einvoice_connections set pushed_vat_regime = 'monthly', pushed_vat_on_debits = false, reports_cursor = 7 where id = ${c}`), "SYSTEM");
    await expect(as(A, (tx) => tx.execute(sql`update einvoice_connections set activated_at = now() where id = ${c}`), "SYSTEM")).rejects.toThrow();
  });

  it("réglages : TVA par mois ou trimestre seulement si l'entreprise facture la TVA ; pays du client ; taux d'une recette", async () => {
    const base = await owner.db.execute<Record<string, unknown>>(sql`select * from organization_tax_settings where organization_id = ${A.orgId} order by confirmed_at desc nulls last limit 1`);
    const row = base[0]!;
    const insertWith = (chargesVat: string, period: string | null) =>
      owner.db.execute(sql`insert into organization_tax_settings select (jsonb_populate_record(null::organization_tax_settings,
        ${JSON.stringify({ ...row, id: crypto.randomUUID(), charges_vat: chargesVat, vat_period: period })}::jsonb)).*`);
    await expect(insertWith("NO", "MENSUELLE")).rejects.toMatchObject(failMsg(/tax_settings_vat_period/));
    const cl = await one(A, sql`insert into clients (organization_id, kind, name, created_by) values (${A.orgId}, 'PARTICULIER', 'Jeanne', ${A.adminId}) returning id`);
    {
      expect((await owner.db.execute<{ country: string }>(sql`select country from clients where id = ${cl}`))[0]!.country).toBe("FR");
      await as(A, (tx) => tx.execute(sql`update clients set country = 'BE' where id = ${cl}`));
      await expect(as(A, (tx) => tx.execute(sql`update clients set country = 'belgique' where id = ${cl}`))).rejects.toMatchObject(failMsg(/clients_country/));
    }
    const rec = (vat: number | null, amount = 12000, cancels: string | null = null) =>
      one(A, sql`insert into receipt_entries (organization_id, kind, received_on, amount_cents, method, nature, client_label, cancels_entry_id, vat_bp, created_by)
        values (${A.orgId}, 'RECETTE', '2027-09-01', ${amount}, 'ESPECES', 'BIEN', 'Client de passage', ${cancels}, ${vat}, ${A.adminId}) returning id`);
    await expect(rec(10_001)).rejects.toMatchObject(failMsg(/receipt_entries_vat/));
    const r20 = await rec(2000);
    // Une annulation reprend le même taux que l'écriture annulée.
    await expect(rec(1000, 12000, r20)).rejects.toMatchObject(failMsg(/incohérente/));
    await rec(2000, 12000, r20);
  });
});
