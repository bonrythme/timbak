import { organizationTaxSettings } from "@timbak/db";
import { appDb, ownerDb } from "@timbak/db/testing";
import { eq, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { createFakeEInvoicePlatform } from "../providers/einvoice.js";
import { KEY, outgoingServer, readyOrg, req, type OutT } from "./outgoing-test-support.js";
import { runReports, type ReportsDeps } from "./report-job.js";
import { withOrgSyncLock } from "./tokens.js";

/*
 * T2.4 étape 3c (ADR-034) — tâche de nuit des déclarations : régime de TVA, incertains tranchés avant tout envoi,
 * un envoi par sorte, jamais deux fois, transmissions relues. Faux fournisseur, aucun appel réel.
 */
const app = appDb();
const owner = ownerDb();
afterAll(async () => {
  await app.close();
  await owner.close();
});

const DAY = "2027-09-10";
/** 01:30 à Paris le lendemain (heure d'été, UTC+2). */
const NIGHT = new Date("2027-09-10T23:30:00Z");

async function setup(o: { territory?: "FR_METRO" | "REUNION" | "GUYANE"; postalCode?: string } = {}) {
  const t = outgoingServer(app.db, createFakeEInvoicePlatform());
  const a = await readyOrg(t, owner);
  if (o.territory && o.territory !== "FR_METRO") {
    const [cur] = await owner.db.select().from(organizationTaxSettings).where(eq(organizationTaxSettings.organizationId, a.orgId));
    await owner.db.insert(organizationTaxSettings).values({ ...cur!, id: undefined, territory: o.territory, confirmedAt: new Date(Date.now() + 1000) });
  }
  const client = (
    await req(t, "POST", "/clients", a.token, { name: "Jeanne Martin", email: null, phone: null, addressLine1: "1 rue Haute", addressLine2: null, postalCode: o.postalCode ?? "75011", city: "Paris", kind: "PARTICULIER", siren: null })
  ).json();
  const logs: [string, Record<string, string | number> | undefined][] = [];
  const deps: ReportsDeps = { db: app.db, platform: t.platform, tokenKey: KEY, now: () => t.clock.now, log: (e, f) => logs.push([e, f]) };
  return { t, ...a, particulier: client.id as string, deps, logs };
}
type S = Awaited<ReturnType<typeof setup>>;

/** Horloge avancée de plusieurs mois : la session du dirigeant a expiré, il se reconnecte. */
async function relog(s: S, at: Date) {
  s.t.clock.now = at;
  const [u] = await owner.db.execute<{ email: string }>(sql`select email from users where id = ${s.userId}`);
  const before = s.t.email.sent.length;
  await s.t.server.inject({ method: "POST", url: "/auth/login/request", payload: { email: u!.email }, remoteAddress: `10.9.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` });
  const code = (await s.t.waitForEmails(before + 1)).at(-1)!.code;
  s.token = (await s.t.server.inject({ method: "POST", url: "/auth/login/verify", payload: { email: u!.email, code } })).json().token as string;
}

/** Facture émise ce jour-là (horloge du serveur) à un particulier ; paiement facultatif. */
async function sell(s: S, day: string, cents: number, o: { pay?: boolean; at?: string } = {}) {
  await relog(s, new Date(o.at ?? `${day}T10:00:00Z`));
  const d = (
    await req(s.t, "POST", "/invoices", s.token, {
      clientId: s.particulier,
      site: null,
      operationDate: day,
      purchaseOrder: null,
      paymentDays: 30,
      note: null,
      lines: [{ catalogItemId: null, label: "Pose", unit: "FORFAIT", qtyMilli: 1_000, unitPriceCents: cents, vatCategory: "NORMAL", nature: "SERVICE" }],
    })
  ).json();
  const issued = await req(s.t, "POST", `/invoices/${d.id}/issue`, s.token, { updatedAt: d.updatedAt, totalTtcCents: d.totalTtcCents });
  expect(issued.json()).toMatchObject({ status: "EMISE" });
  if (o.pay) expect((await req(s.t, "POST", `/invoices/${d.id}/payments`, s.token, { paidOn: day, method: "VIREMENT", amountCents: cents })).statusCode).toBe(201);
  return d.id as string;
}
const night = (s: S, at = NIGHT) => {
  s.t.clock.now = at;
  return runReports(s.deps, s.orgId);
};
const reports = (orgId: string) =>
  owner.db.execute<{ kind: string; state: string; attempts: number; platform_ids: number[] | null; failure: string | null }>(
    sql`select kind::text, state::text, attempts, platform_ids, failure from einvoice_reports where organization_id = ${orgId} order by created_at`,
  );

describe("tâche de nuit des déclarations", () => {
  it("franchise : régime « exonération » envoyé une fois ; ventes et encaissements du jour envoyés une fois", async () => {
    const s = await setup();
    await sell(s, DAY, 12_000, { pay: true });
    expect(await night(s)).toEqual({ sent: 2, refused: 0, pending: 0 });
    expect(s.t.platform.vatRegimes.get(s.siren)).toEqual({ vatRegime: "vat_exemption", hasVatOnDebits: false });
    expect(s.t.platform.b2cTransactions.map((x) => x.body)).toEqual([
      { date: DAY, category_code: "TPS1", currency: "EUR", role_code: "SE", tax_exclusive_amount: "120.00", tax_total: "0.00", tax_subtotals: [{ tax_percent: "0.00", taxable_amount: "120.00", tax_total: "0.00" }] },
    ]);
    expect(s.t.platform.b2cPayments.map((x) => x.body)).toEqual([{ date: DAY, subtotals: [{ tax_percent: "0.00", amount: "120.00", currency_code: "EUR" }] }]);
    expect((await reports(s.orgId)).map((r) => r.state)).toEqual(["ENVOYE", "ENVOYE"]);
    // Nuit suivante : rien de neuf, régime inchangé, aucun envoi.
    expect(await night(s, new Date("2027-09-11T23:30:00Z"))).toEqual({ sent: 0, refused: 0, pending: 0 });
    expect(s.t.platform.calls.setVatRegime).toBe(1);
    expect(s.t.platform.b2cTransactions).toHaveLength(1);
  });

  it("avant le 01/09/2027 : rien ne part ; à 23:30 la veille, la vente du jour attend la nuit", async () => {
    const s = await setup();
    await sell(s, "2027-08-30", 5_000);
    expect(await night(s, new Date("2027-08-30T23:30:00Z"))).toEqual({ sent: 0, refused: 0, pending: 0 });
    expect(s.t.platform.b2cTransactions).toHaveLength(0);
    await sell(s, DAY, 5_000);
    expect(await night(s, new Date("2027-09-10T21:30:00Z"))).toMatchObject({ sent: 0 });
    expect(await night(s)).toMatchObject({ sent: 1 });
  });

  it("nuit en panne puis reprise : l'envoi enregistré malgré la panne est retrouvé, jamais renvoyé", async () => {
    const s = await setup();
    await sell(s, DAY, 7_000);
    s.t.platform.failNext("postB2cTransactions", "INCERTAIN", { applied: true });
    expect(await night(s)).toMatchObject({ sent: 0, pending: 1 });
    expect((await reports(s.orgId))[0]).toMatchObject({ state: "INCERTAIN", attempts: 1 });
    await night(s, new Date("2027-09-11T23:30:00Z"));
    expect(s.t.platform.b2cTransactions).toHaveLength(1);
    expect((await reports(s.orgId))[0]).toMatchObject({ state: "ENVOYE", platform_ids: [s.t.platform.b2cTransactions[0]!.id] });
  });

  it("panne sans enregistrement : renvoyé après 10 minutes, une seule fois", async () => {
    const s = await setup();
    await sell(s, DAY, 7_000);
    s.t.platform.failNext("postB2cTransactions", "INCERTAIN");
    await night(s);
    await night(s, new Date(NIGHT.getTime() + 5 * 60_000));
    expect(s.t.platform.calls.postB2cTransactions).toBe(1);
    await night(s, new Date(NIGHT.getTime() + 11 * 60_000));
    expect(s.t.platform.b2cTransactions).toHaveLength(1);
    expect((await reports(s.orgId))[0]).toMatchObject({ state: "ENVOYE", attempts: 2 });
  });

  it("deux totaux identiques le même jour, l'un déjà enregistré : l'incertain n'est pas tranché « envoyé » à tort", async () => {
    const s = await setup();
    await sell(s, DAY, 9_000);
    await night(s);
    // Recette saisie en retard, même jour et même montant : un second total identique.
    await relog(s, new Date("2027-09-11T10:00:00Z"));
    expect((await req(s.t, "POST", "/micro/receipts", s.token, { kind: "RECETTE", receivedOn: DAY, amountCents: 9_000, method: "ESPECES", nature: "SERVICE", clientLabel: null, invoiceId: null, reference: null })).statusCode).toBe(201);
    s.t.platform.failNext("postB2cTransactions", "INCERTAIN");
    const n2 = new Date("2027-09-11T23:30:00Z");
    await night(s, n2);
    await night(s, new Date(n2.getTime() + 11 * 60_000));
    expect(s.t.platform.b2cTransactions).toHaveLength(2);
    const ids = (await reports(s.orgId)).filter((r) => r.kind === "TRANSACTIONS").map((r) => r.platform_ids);
    expect(ids).toEqual([[s.t.platform.b2cTransactions[0]!.id], [s.t.platform.b2cTransactions[1]!.id]]);
  });

  it("refus de la plateforme : envoi « refusé » avec le message, éléments gardés, rien ne repart seul", async () => {
    const s = await setup();
    await sell(s, DAY, 7_000);
    s.t.platform.failNext("postB2cTransactions", "REFUSE");
    expect(await night(s)).toMatchObject({ refused: 1 });
    expect((await reports(s.orgId))[0]).toMatchObject({ state: "REFUSE", failure: "Refusé par la plateforme." });
    await night(s, new Date("2027-09-11T23:30:00Z"));
    expect(s.t.platform.calls.postB2cTransactions).toBe(1);
    expect(s.logs.some(([e]) => e === "declaration_refusee")).toBe(true);
  });

  it("TVA sans rythme : aucun appel ; Guyane : rien ; option sur les débits changée : régime renvoyé", async () => {
    const s = await setup();
    const [cur] = await owner.db.select().from(organizationTaxSettings).where(eq(organizationTaxSettings.organizationId, s.orgId));
    await owner.db.insert(organizationTaxSettings).values({ ...cur!, id: undefined, isMicro: false, microActivity: null, cfpCategory: null, vlOption: null, declarationPeriod: null, chargesVat: "YES", confirmedAt: new Date(Date.now() + 1000) });
    expect(await night(s)).toEqual({ skipped: "RYTHME_TVA" });
    expect(s.t.platform.calls.setVatRegime + s.t.platform.calls.postB2cTransactions).toBe(0);
    await owner.db.insert(organizationTaxSettings).values({ ...cur!, id: undefined, isMicro: false, microActivity: null, cfpCategory: null, vlOption: null, declarationPeriod: null, chargesVat: "YES", vatPeriod: "TRIMESTRIELLE", confirmedAt: new Date(Date.now() + 2000) });
    await night(s);
    expect(s.t.platform.vatRegimes.get(s.siren)).toEqual({ vatRegime: "quarterly", hasVatOnDebits: false });
    await owner.db.execute(sql`update invoice_settings set vat_on_debits = true where organization_id = ${s.orgId}`);
    await night(s, new Date("2027-09-11T23:30:00Z"));
    expect(s.t.platform.vatRegimes.get(s.siren)).toEqual({ vatRegime: "quarterly", hasVatOnDebits: true });
    expect(s.t.platform.calls.setVatRegime).toBe(2);
    const g = await setup({ territory: "GUYANE", postalCode: "97300" });
    expect(await night(g)).toEqual({ skipped: "TERRITOIRE" });
  });

  it("deux nuits en même temps : un seul envoi", async () => {
    const s = await setup();
    await sell(s, DAY, 7_000);
    s.t.clock.now = NIGHT;
    const [a, b] = await Promise.all([runReports(s.deps, s.orgId), runReports(s.deps, s.orgId)]);
    expect([a, b]).toContainEqual({ retryAt: new Date(NIGHT.getTime() + 5_000) });
    expect(s.t.platform.b2cTransactions).toHaveLength(1);
  });

  it("beaucoup de jours : envois de 150 totaux au plus ; après un envoi incertain, plus rien de la même sorte cette nuit (revue I5)", async () => {
    const s = await setup();
    // 160 jours de recettes sans facture (prestations) : 160 totaux de ventes et 160 d'encaissements.
    await owner.db.execute(sql`insert into receipt_entries (organization_id, kind, received_on, amount_cents, method, nature, created_by)
      select ${s.orgId}, 'RECETTE', d::date, 1000, 'ESPECES', 'SERVICE', ${s.userId} from generate_series('2027-09-01'::date, '2028-02-07'::date, interval '1 day') d`);
    s.t.platform.failNext("postB2cTransactions", "INCERTAIN");
    await night(s, new Date("2028-02-08T00:30:00Z"));
    const rs = await owner.db.execute<{ kind: string; state: string; n: number }>(
      sql`select kind::text, state::text, jsonb_array_length(payload)::int as n from einvoice_reports where organization_id = ${s.orgId} order by kind, created_at`,
    );
    expect(rs.filter((r) => r.kind === "TRANSACTIONS").map((r) => r.n).sort((a, b) => a - b)).toEqual([10, 150]);
    expect(rs.every((r) => r.n <= 150)).toBe(true);
    expect(s.t.platform.calls.postB2cTransactions).toBe(1);
    expect(rs.filter((r) => r.kind === "TRANSACTIONS").map((r) => r.state).sort()).toEqual(["EN_ATTENTE", "INCERTAIN"]);
  });

  it("lecture en cours pour l'entreprise : la nuit est repoussée de 5 s, pas perdue (revue C1)", async () => {
    const s = await setup();
    await sell(s, DAY, 7_000);
    s.t.clock.now = NIGHT;
    let r: unknown;
    await withOrgSyncLock(app.db, s.orgId, async () => {
      r = await runReports(s.deps, s.orgId);
    });
    expect(r).toEqual({ retryAt: new Date(NIGHT.getTime() + 5_000) });
    expect(s.t.platform.b2cTransactions).toHaveLength(0);
    expect(await night(s)).toMatchObject({ sent: 1 });
  });

  it("transmission refusée par l'administration : alerte une seule fois, rien n'est renvoyé", async () => {
    const s = await setup();
    s.t.platform.addEreporting(s.siren, { kind: "transaction", start: "2027-09-01", end: "2027-09-10", status: "ppf:ereporting-rejected" });
    await night(s);
    await night(s, new Date("2027-09-11T23:30:00Z"));
    expect(s.logs.filter(([e]) => e === "declaration_refusee_administration")).toHaveLength(1);
    const rows = await owner.db.execute<{ last_status: string }>(sql`select last_status from einvoice_platform_reportings where organization_id = ${s.orgId}`);
    expect(rows.map((r) => r.last_status)).toEqual(["ppf:ereporting-rejected"]);
  });

  it("La Réunion : à 01:30 locale (21:30 UTC la veille), la vente de la veille part", async () => {
    const s = await setup({ territory: "REUNION", postalCode: "97400" });
    await sell(s, DAY, 7_000, { at: `${DAY}T08:00:00Z` });
    expect(await night(s, new Date("2027-09-10T19:30:00Z"))).toMatchObject({ sent: 0 });
    expect(await night(s, new Date("2027-09-10T21:30:00Z"))).toMatchObject({ sent: 1 });
    expect(s.t.platform.b2cTransactions[0]!.body.date).toBe(DAY);
  });
});
