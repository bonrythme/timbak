import { parsePeriod, type ClassifyInput, type ParsedLine } from "@timbak/shared";
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { commitImport, createAccount, withdrawImport, type ParsedStatement } from "./bank.js";
import { getAnalytics } from "./analytics.js";
import { addEntry, classifyExpense, deleteEntry, getExpenseRegister, linkExpense, unlinkExpense } from "./expenses.js";
import { withOrgContext, type OrgContext } from "./org-context.js";
import { organizationTaxSettings } from "./schema/index.js";
import { appDb, countAs, ownerDb, seedQuoteReadyOrg, type SeededOrg } from "./test-helpers.js";

/* T2.6 étape 2 (ADR-037) — Mes frais en base : registre, classement, saisie, liens, retrait d'import. */

const owner = ownerDb();
const app = appDb();
afterAll(async () => {
  await app.close();
  await owner.close();
});

const asAdmin = (o: SeededOrg): OrgContext => ({ orgId: o.orgId, userId: o.adminId, role: "ADMIN" });
const as = <T>(o: SeededOrg, fn: Parameters<typeof withOrgContext<T>>[2]) => withOrgContext<T>(app.db, asAdmin(o), fn);
const DEC = parsePeriod("2026-12-01", "2026-12-31")!;
const NOV = parsePeriod("2026-11-01", "2026-11-30")!;

let tick = 1;
async function org(label: string, chargesVat: "YES" | "NO" = "YES"): Promise<SeededOrg> {
  const o = await seedQuoteReadyOrg(owner, label);
  await owner.db.insert(organizationTaxSettings).values({
    organizationId: o.orgId, territory: "FR_METRO", isMicro: chargesVat === "NO", microActivity: chargesVat === "NO" ? "SERVICES_BIC" : null,
    cfpCategory: chargesVat === "NO" ? "ARTISAN" : null, vlOption: chargesVat === "NO" ? false : null, activityStart: chargesVat === "NO" ? "2026-09-01" : null,
    chargesVat, confirmedRates: [], confirmedBy: o.adminId, declarationPeriod: chargesVat === "NO" ? "MENSUELLE" : null, secondMicroActivity: null,
    confirmedAt: new Date(Date.now() + 1000 * tick++),
  });
  return o;
}
const L = (operationOn: string, label: string, amountCents: number): ParsedLine => ({ operationOn, label, amountCents, bankRef: null });
async function bank(o: SeededOrg, lines: ParsedLine[]): Promise<{ importId: string }> {
  const acc = (await as(o, (tx) => createAccount(tx, { name: "Compte " + tick++, last4: "5678" }, o.adminId))).id;
  const dates = lines.map((l) => l.operationOn).sort();
  const s: ParsedStatement = { format: "CSV", lines, period: { start: dates[0]!, end: dates.at(-1)! }, balance: null };
  const r = await as(o, (tx) => commitImport(tx, acc, s, o.adminId));
  if ("error" in r) throw new Error(r.error);
  return r;
}
let platform = 70_000_000;
async function received(o: SeededOrg, v: { issueDate?: string; ttc?: number | null; ht?: number | null; credit?: boolean; state?: string; seller?: string; siren?: string | null; check?: boolean } = {}) {
  const r = await owner.db.execute<{ id: string }>(sql`insert into received_invoices (organization_id, platform_invoice_id, received_at, is_credit_note, seller_name, seller_siren, number, issue_date, due_date, currency, total_ht_cents, total_vat_cents, total_ttc_cents, amounts_to_check, state, state_changed_at)
    values (${o.orgId}, ${platform++}, '2026-12-03T08:00:00Z', ${v.credit ?? false}, ${v.seller ?? "Point P"}, ${v.siren === undefined ? "123456789" : v.siren}, 'F-88213', ${v.issueDate ?? "2026-12-02"}, '2027-01-01', 'EUR',
      ${v.ht === undefined ? 20_000 : v.ht}, 4000, ${v.ttc === undefined ? 24_000 : v.ttc}, ${v.check ?? false}, ${v.state ?? "A_REGARDER"}, now()) returning id`);
  return r[0]!.id;
}
const register = (o: SeededOrg, p = DEC) => as(o, (tx) => getExpenseRegister(tx, p));
const rowOf = async (o: SeededOrg, key: string, p = DEC) => (await register(o, p)).rows.find((r) => r.key === key);
const C = (o: Partial<ClassifyInput> = {}): ClassifyInput => ({ category: "MATERIAUX", notReason: null, vat: { mode: "FACTURE" }, amounts: null, suggestedBy: "AUCUN", ...o });
const lineId = async (o: SeededOrg, label: string) => (await owner.db.execute<{ id: string }>(sql`select id from bank_lines where organization_id = ${o.orgId} and label = ${label}`))[0]!.id;

describe("registre et classement", () => {
  it("sortie classée à l'import, facture arrivée ensuite, reliée puis déliée : comptée une fois, change de mois, la sortie retrouve sa catégorie", async () => {
    const O = await org("FraisLien");
    await bank(O, [L("2026-12-05", "PRLV POINT P", -24_000)]);
    const l = await lineId(O, "PRLV POINT P");
    expect(await as(O, (tx) => classifyExpense(tx, "BANQUE", l, C({ category: "OUTILLAGE", vat: { mode: "TAUX", rateBp: 2000 } }), O.adminId))).toEqual({ ok: true });
    const r = await received(O, { issueDate: "2026-11-28" });
    expect((await register(O)).summary.totalCents).toBe(20_000);
    expect(await as(O, (tx) => linkExpense(tx, { bankLineId: l, doc: { source: "RECUE", id: r } }, O.adminId))).toEqual({ ok: true });
    // La facture reprend la catégorie de la sortie ; elle compte en novembre, à sa date, une seule fois.
    expect((await register(O)).summary.totalCents).toBe(0);
    expect(await rowOf(O, `RECUE:${r}`, NOV)).toMatchObject({ category: "OUTILLAGE", countedCents: 20_000, linkedBankLineId: l, vat: { mode: "FACTURE" } });
    expect(await rowOf(O, `BANQUE:${l}`)).toBeUndefined();
    expect(await as(O, (tx) => unlinkExpense(tx, l))).toEqual({ ok: true });
    expect(await rowOf(O, `BANQUE:${l}`)).toMatchObject({ status: "CLASSE", category: "OUTILLAGE", countedCents: 20_000 });
  });

  it("facture classée puis refusée : sort des frais et du rappel ; reliée, la sortie revient à classer et se relie ailleurs", async () => {
    const O = await org("FraisRefus");
    await bank(O, [L("2026-12-05", "PRLV POINT P", -24_000)]);
    const l = await lineId(O, "PRLV POINT P");
    const r = await received(O);
    await as(O, (tx) => classifyExpense(tx, "RECUE", r, C(), O.adminId));
    expect(await as(O, (tx) => linkExpense(tx, { bankLineId: l, doc: { source: "RECUE", id: r } }, O.adminId))).toEqual({ ok: true });
    await owner.db.execute(sql`update received_invoices set state = 'REFUSEE' where id = ${r}`);
    const reg = await register(O);
    expect(reg.rows.find((x) => x.key === `RECUE:${r}`)).toBeUndefined();
    expect(reg.summary.totalCents).toBe(0);
    expect(reg.rows.find((x) => x.key === `BANQUE:${l}`)).toMatchObject({ status: "A_CLASSER" });
    expect(reg.summary.toClassify).toEqual({ count: 1, cents: 24_000 });
    // Le lien vers la facture refusée ne bloque pas un nouveau lien.
    const r2 = await received(O, { seller: "Point P bis" });
    expect(await as(O, (tx) => linkExpense(tx, { bankLineId: l, doc: { source: "RECUE", id: r2 } }, O.adminId))).toEqual({ ok: true });
    expect(await countAs(owner, "expense_links", `organization_id = '${O.orgId}'`)).toBe(1);
    // Une facture refusée ne se classe plus.
    expect(await as(O, (tx) => classifyExpense(tx, "RECUE", r, C(), O.adminId))).toEqual({ error: "INTROUVABLE" });
  });

  it("facture « Ancienne » à classer ; illisible : montants exigés ; avoir compté en négatif", async () => {
    const O = await org("FraisAncienne");
    const a = await received(O, { state: "ANCIENNE" });
    const bad = await received(O, { check: true, ttc: null, ht: null });
    const av = await received(O, { credit: true, ttc: 1_200, ht: 1_000 });
    expect((await register(O)).summary.toClassify.count).toBe(3);
    expect(await as(O, (tx) => classifyExpense(tx, "RECUE", bad, C(), O.adminId))).toEqual({ error: "MONTANTS_REQUIS" });
    expect(await as(O, (tx) => classifyExpense(tx, "RECUE", bad, C({ amounts: { ttcCents: 1_200, htCents: 1_000 } }), O.adminId))).toEqual({ ok: true });
    expect(await as(O, (tx) => classifyExpense(tx, "RECUE", a, C({ amounts: { ttcCents: 1, htCents: 1 } }), O.adminId))).toEqual({ error: "MONTANTS_INTERDITS" });
    await as(O, (tx) => classifyExpense(tx, "RECUE", av, C(), O.adminId));
    const s = (await register(O)).summary;
    expect(s.totalCents).toBe(1_000 - 1_000);
    expect(s.toClassify.count).toBe(1);
  });

  it("TVA : taux absent de la table refusé, FACTURE refusée sur une sortie, TVA exigée pour une entreprise à TVA, ignorée en franchise", async () => {
    const O = await org("FraisTva");
    await bank(O, [L("2026-12-04", "CB TOTAL", -6_240)]);
    const l = await lineId(O, "CB TOTAL");
    expect(await as(O, (tx) => classifyExpense(tx, "BANQUE", l, C({ vat: { mode: "TAUX", rateBp: 850 } }), O.adminId))).toEqual({ error: "TAUX_INCONNU" });
    expect(await as(O, (tx) => classifyExpense(tx, "BANQUE", l, C({ vat: { mode: "FACTURE" } }), O.adminId))).toEqual({ error: "TVA_INVALIDE" });
    expect(await as(O, (tx) => classifyExpense(tx, "BANQUE", l, C({ vat: null }), O.adminId))).toEqual({ error: "TVA_REQUISE" });
    expect(await as(O, (tx) => classifyExpense(tx, "BANQUE", l, C({ vat: { mode: "MONTANT", cents: 7_000 } }), O.adminId))).toEqual({ error: "TVA_INVALIDE" });
    expect(await as(O, (tx) => classifyExpense(tx, "BANQUE", l, C({ category: "VEHICULE", vat: { mode: "MONTANT", cents: 1_040 } }), O.adminId))).toEqual({ ok: true });
    expect(await rowOf(O, `BANQUE:${l}`)).toMatchObject({ countedCents: 5_200, category: "VEHICULE" });
    // Reclasser = modifier la fiche.
    expect(await as(O, (tx) => classifyExpense(tx, "BANQUE", l, C({ category: "VEHICULE", vat: { mode: "INCONNUE" } }), O.adminId))).toEqual({ ok: true });
    expect((await register(O)).summary.vatUnknownCents).toBe(6_240);
    const F = await org("FraisFranchise", "NO");
    await bank(F, [L("2026-12-04", "CB TOTAL", -6_240)]);
    const lf = await lineId(F, "CB TOTAL");
    expect(await as(F, (tx) => classifyExpense(tx, "BANQUE", lf, C({ category: "VEHICULE", vat: { mode: "TAUX", rateBp: 2000 } }), F.adminId))).toEqual({ ok: true });
    expect(await rowOf(F, `BANQUE:${lf}`)).toMatchObject({ countedCents: 6_240, vat: { mode: null } });
  });

  it("sorties pointées URSSAF dans Ma banque reprises d'office ; entrées jamais ; sortie d'un autre compte pointée refusée au classement", async () => {
    const O = await org("FraisAuto", "NO");
    await bank(O, [L("2026-12-10", "PRLV URSSAF", -45_000), L("2026-12-11", "VIR CLIENT", 10_000)]);
    const u = await lineId(O, "PRLV URSSAF");
    await owner.db.execute(sql`insert into bank_matches (organization_id, line_id, kind, created_by) values (${O.orgId}, ${u}, 'IGNOREE', ${O.adminId})`);
    expect(await rowOf(O, `BANQUE:${u}`)).toMatchObject({ status: "A_CLASSER", suggestion: { category: "PAS_UN_FRAIS", by: "MOTS" } });
    expect((await register(O)).rows.some((r) => r.label === "VIR CLIENT")).toBe(false);
  });
});

describe("saisie et liens", () => {
  it("saisie : écrite avec sa fiche dans la même transaction ; refusée en entier si la fiche est invalide", async () => {
    const O = await org("FraisSaisie");
    const ok = await as(O, (tx) => addEntry(tx, { spentOn: "2026-12-04", supplier: "Station Total", label: null, amountTtcCents: 6_240, classification: C({ category: "VEHICULE", vat: { mode: "TAUX", rateBp: 2000 } }) }, O.adminId));
    expect(ok).toMatchObject({ id: expect.any(String) });
    expect(await as(O, (tx) => addEntry(tx, { spentOn: "2026-12-04", supplier: "X", label: null, amountTtcCents: 100, classification: C({ category: "VEHICULE", vat: { mode: "TAUX", rateBp: 850 } }) }, O.adminId))).toEqual({ error: "TAUX_INCONNU" });
    expect(await countAs(owner, "expense_entries", `organization_id = '${O.orgId}'`)).toBe(1);
    expect(await countAs(owner, "expense_classifications", `organization_id = '${O.orgId}'`)).toBe(1);
    expect((await register(O)).summary.totalCents).toBe(5_200);
  });

  it("lien : montants différents, avoir, deux onglets ; saisie reliée non supprimable ; retrait d'import refusé", async () => {
    const O = await org("FraisLiens");
    const imp = await bank(O, [L("2026-12-05", "CB STATION", -6_240), L("2026-12-06", "CB AUTRE", -1_000)]);
    const l = await lineId(O, "CB STATION");
    const e = await as(O, (tx) => addEntry(tx, { spentOn: "2026-12-04", supplier: "Station Total", label: null, amountTtcCents: 6_240, classification: C({ category: "VEHICULE", vat: { mode: "INCONNUE" } }) }, O.adminId));
    if (!("id" in e)) throw new Error("saisie");
    expect(await rowOf(O, `SAISIE:${e.id}`)).toMatchObject({ linkProposal: { bankLineId: l } });
    const autre = await lineId(O, "CB AUTRE");
    expect(await as(O, (tx) => linkExpense(tx, { bankLineId: autre, doc: { source: "SAISIE", id: e.id } }, O.adminId))).toEqual({ error: "MONTANTS_DIFFERENTS" });
    const av = await received(O, { credit: true, ttc: 6_240 });
    expect(await as(O, (tx) => linkExpense(tx, { bankLineId: l, doc: { source: "RECUE", id: av } }, O.adminId))).toEqual({ error: "AVOIR" });
    const both = await Promise.all([0, 1].map(() => as(O, (tx) => linkExpense(tx, { bankLineId: l, doc: { source: "SAISIE", id: e.id } }, O.adminId))));
    expect(both.filter((b) => "ok" in b)).toHaveLength(1);
    expect(both.find((b) => "error" in b)).toEqual({ error: "DEJA_RELIEE" });
    expect(await as(O, (tx) => deleteEntry(tx, e.id))).toEqual({ error: "RELIEE" });
    expect(await as(O, (tx) => withdrawImport(tx, imp.importId, O.adminId))).toBe("LIGNES_RELIEES");
    expect(await as(O, (tx) => unlinkExpense(tx, l))).toEqual({ ok: true });
    expect(await as(O, (tx) => deleteEntry(tx, e.id))).toEqual({ ok: true });
    expect((await register(O)).rows.some((r) => r.key === `SAISIE:${e.id}`)).toBe(false);
  });

  it("retrait d'un import dont une ligne est classée : ligne ignorée ; au réimport, sa catégorie revient en proposition sûre", async () => {
    const O = await org("FraisReimport");
    const imp = await bank(O, [L("2026-12-07", "PRLV ORANGE SA", -3_999)]);
    const l = await lineId(O, "PRLV ORANGE SA");
    await as(O, (tx) => classifyExpense(tx, "BANQUE", l, C({ category: "TELEPHONE", vat: { mode: "TAUX", rateBp: 2000 } }), O.adminId));
    expect(await as(O, (tx) => withdrawImport(tx, imp.importId, O.adminId))).toBe("OK");
    expect((await register(O)).rows).toEqual([]);
    await bank(O, [L("2026-12-07", "PRLV ORANGE SA", -3_999)]);
    const reg = await register(O);
    expect(reg.rows).toHaveLength(1);
    expect(reg.rows[0]).toMatchObject({ status: "A_CLASSER", suggestion: { category: "TELEPHONE", safe: true, vat: { mode: "TAUX", rateBp: 2000 } } });
  });

  it("analyse d'activité : frais classés comptés par catégorie, saisie non classée absente, sources détectées ; B ne voit rien", async () => {
    const O = await org("AnaFrais");
    const P = await org("AnaFraisB");
    expect((await as(P, (tx) => getAnalytics(tx, DEC, "2027-01-10"))).figures.expenses.hasSources).toBe(false);
    await as(O, (tx) => addEntry(tx, { spentOn: "2026-12-04", supplier: "Station Total", label: null, amountTtcCents: 6_000, classification: C({ category: "VEHICULE", vat: { mode: "TAUX", rateBp: 2000 } }) }, O.adminId));
    const a = await as(O, (tx) => getAnalytics(tx, DEC, "2027-01-10"));
    expect(a.figures.expenses.hasSources).toBe(true);
    expect(a.figures.expenses.totalCents).toBe(5_000);
    expect(a.figures.expenses.byCategory.map((c) => [c.category, c.cents])).toEqual([["VEHICULE", 5_000]]);
    const b = await as(P, (tx) => getAnalytics(tx, DEC, "2027-01-10"));
    expect(b.figures.expenses.totalCents).toBe(0);
  });

  it("revue I4 : sortie reliée à une facture ensuite refusée : le retrait du relevé n'est plus bloqué", async () => {
    const O = await org("FraisRefusRetrait");
    const imp = await bank(O, [L("2026-12-05", "PRLV POINT P", -24_000)]);
    const l = await lineId(O, "PRLV POINT P");
    const r = await received(O);
    expect(await as(O, (tx) => linkExpense(tx, { bankLineId: l, doc: { source: "RECUE", id: r } }, O.adminId))).toEqual({ ok: true });
    expect(await as(O, (tx) => withdrawImport(tx, imp.importId, O.adminId))).toBe("LIGNES_RELIEES");
    await owner.db.execute(sql`update received_invoices set state = 'REFUSEE' where id = ${r}`);
    expect(await as(O, (tx) => withdrawImport(tx, imp.importId, O.adminId))).toBe("OK");
  });
});
