import { THRESHOLDS } from "@timbak/shared";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withOrgContext, type OrgContext } from "./org-context.js";
import { appDb, countAs, ownerDb, seedOrg, type SeededOrg } from "./test-helpers.js";

/*
 * T2.4 étape 1 (ADR-030) — verrous de la migration 0014 : livre des recettes et déclarations en ajout seulement,
 * isolation entre entreprises, salarié sans accès, seuils en lecture seule, activité mixte cohérente.
 */
const owner = ownerDb();
const app = appDb();
let A: SeededOrg;
let B: SeededOrg;

const ctx = (o: SeededOrg, role: "ADMIN" | "FIELD" | "SYSTEM" = "ADMIN"): OrgContext => ({ orgId: o.orgId, userId: role === "FIELD" ? o.fieldId : o.adminId, role });
const as = <T>(o: SeededOrg, fn: Parameters<typeof withOrgContext<T>>[2], role: "ADMIN" | "FIELD" | "SYSTEM" = "ADMIN") => withOrgContext<T>(app.db, ctx(o, role), fn);

const receipt = (o: SeededOrg, extra: { cancels?: string; amount?: number; kind?: string; invoice?: string | null } = {}) =>
  as(o, async (tx) => {
    const r = await tx.execute<{ id: string }>(sql`insert into receipt_entries (organization_id, kind, received_on, amount_cents, method, nature, client_label, invoice_id, cancels_entry_id, created_by)
      values (${o.orgId}, ${extra.kind ?? "RECETTE"}, '2026-12-14', ${extra.amount ?? 2500}, 'ESPECES', 'BIEN', 'Client de passage', ${extra.invoice ?? null}, ${extra.cancels ?? null}, ${o.adminId}) returning id`);
    return r[0]!.id;
  });
const declare = (o: SeededOrg, start = "2026-10-01") =>
  as(o, (tx) =>
    tx.execute(sql`insert into urssaf_declarations (organization_id, period_start, period_end, declared_on, figures, created_by)
      values (${o.orgId}, ${start}, '2026-12-31', '2027-01-10', '{"totalCents":0}'::jsonb, ${o.adminId})`),
  );
const settings = (o: SeededOrg, v: { isMicro: boolean; activity?: string | null; second?: string | null; period?: string | null }) =>
  owner.db.execute(sql`insert into organization_tax_settings (organization_id, territory, is_micro, micro_activity, cfp_category, vl_option, activity_start, charges_vat, confirmed_rates, confirmed_by, declaration_period, second_micro_activity)
    values (${o.orgId}, 'REUNION', ${v.isMicro}, ${v.isMicro ? (v.activity ?? "VENTE") : null}, ${v.isMicro ? "ARTISAN" : null}, ${v.isMicro ? false : null}, '2024-01-01', 'NO', '[]'::jsonb, ${o.adminId}, ${v.period ?? null}, ${v.second ?? null})`);

beforeAll(async () => {
  A = await seedOrg(owner, "MicroA");
  B = await seedOrg(owner, "MicroB");
});
afterAll(async () => {
  await owner.close();
  await app.close();
});

describe("livre des recettes (migration 0014)", () => {
  it("une entreprise ne lit ni n'écrit les écritures de l'autre", async () => {
    const id = await receipt(A);
    expect(await as(B, async (tx) => (await tx.execute(sql`select id from receipt_entries where id = ${id}`)).length)).toBe(0);
    await expect(as(B, (tx) => tx.execute(sql`insert into receipt_entries (organization_id, kind, received_on, amount_cents, method, nature, created_by)
      values (${A.orgId}, 'RECETTE', '2026-12-14', 100, 'ESPECES', 'BIEN', ${B.adminId})`))).rejects.toThrow();
  });
  it("le salarié ne lit rien et n'écrit rien", async () => {
    await receipt(A);
    expect(await as(A, async (tx) => (await tx.execute(sql`select id from receipt_entries`)).length, "FIELD")).toBe(0);
    await expect(as(A, (tx) => tx.execute(sql`insert into receipt_entries (organization_id, kind, received_on, amount_cents, method, nature, created_by)
      values (${A.orgId}, 'RECETTE', '2026-12-14', 100, 'ESPECES', 'BIEN', ${A.fieldId})`), "FIELD")).rejects.toThrow();
  });
  it("ni modification ni suppression, même par le propriétaire", async () => {
    const id = await receipt(A);
    await expect(owner.db.execute(sql`update receipt_entries set amount_cents = 1 where id = ${id}`)).rejects.toMatchObject({ cause: { message: expect.stringMatching(/ajout seulement/) } });
    await expect(owner.db.execute(sql`delete from receipt_entries where id = ${id}`)).rejects.toMatchObject({ cause: { message: expect.stringMatching(/ajout seulement/) } });
  });
  it("annulation : même montant, une seule fois, jamais d'une annulation, jamais d'une autre entreprise", async () => {
    const id = await receipt(A);
    await expect(receipt(A, { cancels: id, amount: 999 })).rejects.toThrow();
    const c = await receipt(A, { cancels: id });
    await expect(receipt(A, { cancels: id })).rejects.toThrow();
    await expect(receipt(A, { cancels: c })).rejects.toThrow();
    const other = await receipt(B);
    await expect(receipt(A, { cancels: other })).rejects.toThrow();
  });
  it("un remboursement vise une facture ; une recette sans facture n'en a pas", async () => {
    await expect(receipt(A, { kind: "REMBOURSEMENT", invoice: null })).rejects.toThrow();
  });
});

describe("déclarations URSSAF notées", () => {
  it("une seule par période, figée, cloisonnée", async () => {
    await declare(A);
    await expect(declare(A)).rejects.toThrow();
    expect(await countAs(owner, "urssaf_declarations", `organization_id = '${A.orgId}'`)).toBe(1);
    await expect(owner.db.execute(sql`update urssaf_declarations set figures = '{}'::jsonb where organization_id = ${A.orgId}`)).rejects.toMatchObject({ cause: { message: expect.stringMatching(/ajout seulement/) } });
    expect(await as(B, async (tx) => (await tx.execute(sql`select id from urssaf_declarations`)).length)).toBe(0);
    expect(await as(A, async (tx) => (await tx.execute(sql`select id from urssaf_declarations`)).length, "FIELD")).toBe(0);
  });
});

describe("seuils de référence", () => {
  it("lecture seule pour l'API, ajout seulement pour le propriétaire", async () => {
    await expect(as(A, (tx) => tx.execute(sql`insert into tax_thresholds (kind, territory, activity, effective_from, amount_cents, label, source_url, verified_on)
      values ('MICRO_PLAFOND', 'FR_METRO', 'VENTE', '2099-01-01', 1, 'x', 'https://exemple.fr', '2026-12-14')`))).rejects.toThrow();
    await expect(owner.db.execute(sql`update tax_thresholds set amount_cents = 1`)).rejects.toThrow();
    await expect(owner.db.execute(sql`delete from tax_thresholds`)).rejects.toThrow();
    await expect(as(A, (tx) => tx.execute(sql`update tax_thresholds set amount_cents = 1`))).rejects.toThrow();
  });
});

describe("réglages : rythme de déclaration et activité mixte", () => {
  it("vente + services accepté ; deux fois la même activité ou deux activités de services refusé", async () => {
    const o = await seedOrg(owner, "Mixte");
    await expect(settings(o, { isMicro: true, activity: "VENTE", second: "SERVICES_BIC", period: "TRIMESTRIELLE" })).resolves.toBeDefined();
    await expect(settings(o, { isMicro: true, activity: "SERVICES_BIC", second: "VENTE", period: "MENSUELLE" })).resolves.toBeDefined();
    await expect(settings(o, { isMicro: true, activity: "VENTE", second: "VENTE" })).rejects.toThrow();
    await expect(settings(o, { isMicro: true, activity: "SERVICES_BIC", second: "LIBERAL_BNC" })).rejects.toThrow();
  });
  it("une entreprise hors micro n'a ni rythme ni 2e activité", async () => {
    const o = await seedOrg(owner, "PasMicro");
    await expect(settings(o, { isMicro: false, period: "MENSUELLE" })).rejects.toThrow();
    await expect(settings(o, { isMicro: false })).resolves.toBeDefined();
  });
});

describe("seuils semés", () => {
  it("les lignes en base sont exactement celles du code", async () => {
    const rows = await app.db.execute<{ kind: string; territory: string; activity: string; effective_from: string; amount_cents: string; label: string; source_url: string; verified_on: string }>(
      sql`select kind, territory, activity, effective_from::text, amount_cents::text, label, source_url, verified_on::text from tax_thresholds`,
    );
    const key = (t: { kind: string; territory: string; activity: string; effectiveFrom: string }) => [t.kind, t.territory, t.activity, t.effectiveFrom].join("|");
    const db = rows
      .map((r) => ({ kind: r.kind, territory: r.territory, activity: r.activity, effectiveFrom: r.effective_from, amountCents: Number(r.amount_cents), label: r.label, sourceUrl: r.source_url, verifiedOn: r.verified_on }))
      .sort((a, b) => key(a).localeCompare(key(b)));
    expect(db).toEqual([...THRESHOLDS].sort((a, b) => key(a).localeCompare(key(b))));
  });
});
