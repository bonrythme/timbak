import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import type { FrozenInvoice, InvoiceDraftInput } from "@timbak/shared";
import { createCatalogItem, recordStockMovement } from "./catalog.js";
import { cancelPayment, recordPayment } from "./invoice-payments.js";
import { putInvoiceSettings } from "./invoice-settings.js";
import { createInvoiceDraft, draftDepositFromQuote, draftFromQuote, getInvoice, issueInvoice } from "./invoices.js";
import { addReceipt, cancelReceipt, getDeclaration, getThresholds, listLedger, recordDeclaration, type LedgerDto, type ReceiptInput } from "./micro.js";
import { withOrgContext, type OrgContext } from "./org-context.js";
import { acceptQuote, createClient, createDraft, getQuote, signQuote } from "./quotes.js";
import { organizationTaxSettings } from "./schema/index.js";
import { appDb, fakeQuotePdf, ownerDb, seedQuoteReadyOrg, type SeededOrg } from "./test-helpers.js";

/* T2.4 étape 1 (ADR-030) — livre des recettes, déclaration notée, seuils : lectures et écritures en base. */

const owner = ownerDb();
const app = appDb();
afterAll(async () => {
  await app.close();
  await owner.close();
});

const asAdmin = (o: SeededOrg): OrgContext => ({ orgId: o.orgId, userId: o.adminId, role: "ADMIN" });
const as = <T>(o: SeededOrg, fn: Parameters<typeof withOrgContext<T>>[2]) => withOrgContext<T>(app.db, asAdmin(o), fn);
const NOW = new Date("2026-12-13T10:00:00Z");
const TODAY = "2026-12-13";
const fakePdf = async (f: FrozenInvoice) => new TextEncoder().encode(`%PDF-1.7 ${f.kind} ${f.number} ${f.totalTtcCents}`.padEnd(200, "x"));

let tick = 1;
/** Nouvelle confirmation des taux (ajout seulement : la plus récente fait foi). */
async function confirm(o: SeededOrg, v: { micro?: boolean; chargesVat?: "YES" | "NO"; second?: "VENTE" | "SERVICES_BIC" | null; rhythm?: "MENSUELLE" | "TRIMESTRIELLE" | null; vl?: boolean; at?: string; vatRates?: number[] } = {}) {
  const micro = v.micro ?? true;
  await owner.db.insert(organizationTaxSettings).values({
    organizationId: o.orgId,
    territory: "FR_METRO",
    isMicro: micro,
    microActivity: micro ? "SERVICES_BIC" : null,
    cfpCategory: micro ? "ARTISAN" : null,
    vlOption: micro ? (v.vl ?? false) : null,
    activityStart: micro ? "2020-01-01" : null,
    chargesVat: v.chargesVat ?? "NO",
    confirmedRates: (v.vatRates ?? []).map((rateBp) => ({ tax: "TVA", activityType: rateBp === 2_000 ? "NORMAL" : "INTERMEDIAIRE", period: "ALL", rateBp, effectiveFrom: "2014-01-01", verifiedOn: "2026-12-13", label: "TVA", sourceUrl: "https://www.impots.gouv.fr" })),
    confirmedBy: o.adminId,
    declarationPeriod: micro ? (v.rhythm === undefined ? "TRIMESTRIELLE" : v.rhythm) : null,
    secondMicroActivity: micro ? (v.second === undefined ? "VENTE" : v.second) : null,
    confirmedAt: v.at ? new Date(`${v.at}T12:00:00Z`) : new Date(Date.now() + 1000 * tick++),
  });
}
async function microOrg(label: string, v: Parameters<typeof confirm>[1] = {}): Promise<SeededOrg> {
  const org = await seedQuoteReadyOrg(owner, label);
  await confirm(org, v);
  await as(org, (tx) =>
    putInvoiceSettings(tx, { paymentDays: 30, latePenaltyText: "Pénalités de retard : trois fois le taux d'intérêt légal", discountText: "néant", vatNumber: "FR83404833048", vatNumberConfirmed: true, shareCapitalCents: null, registration: null, vatOnDebits: false, approvedCenter: false }),
  );
  return org;
}
const newClient = async (o: SeededOrg) =>
  (await as(o, (tx) => createClient(tx, { name: "M. Hoarau", email: "hoarau@exemple.fr", phone: null, addressLine1: "12 chemin des Barreaux", addressLine2: null, postalCode: "97460", city: "Saint-Paul", kind: "PROFESSIONNEL", siren: "732829320" }, o.adminId))).id;

const bien = (cents: number) => ({ catalogItemId: null, label: "Fourniture", unit: "PIECE" as const, qtyMilli: 1_000, unitPriceCents: cents, vatCategory: "NORMAL" as const, nature: "BIEN" as const });
const service = (cents: number) => ({ catalogItemId: null, label: "Pose", unit: "HEURE" as const, qtyMilli: 1_000, unitPriceCents: cents, vatCategory: "NORMAL" as const, nature: "SERVICE" as const });

async function issue(o: SeededOrg, id: string): Promise<{ number: string; ttc: number; ht: number }> {
  return withOrgContext(app.db, asAdmin(o), async (tx) => {
    const seen = await getInvoice(tx, id, TODAY);
    const r = await issueInvoice(tx, id, { now: NOW, userId: o.adminId, seen: { updatedAt: seen?.updatedAt ?? "", totalTtcCents: seen?.totalTtcCents ?? 0 }, buildPdf: fakePdf });
    if ("error" in r) throw new Error(String(r.error));
    const after = await getInvoice(tx, id, TODAY);
    return { number: r.number, ttc: after!.totalTtcCents, ht: after!.totalHtCents };
  });
}
/** Facture émise (lignes données), renvoie son identifiant et ses totaux. */
async function issuedInvoice(o: SeededOrg, lines: InvoiceDraftInput["lines"]) {
  const clientId = await newClient(o);
  const d = await as(o, (tx) => createInvoiceDraft(tx, { clientId, site: null, operationDate: TODAY, purchaseOrder: null, paymentDays: 30, note: null, lines }, o.adminId));
  if ("error" in d) throw new Error(d.error);
  return { id: d.id, ...(await issue(o, d.id)) };
}
const pay = async (o: SeededOrg, invoiceId: string, cents: number, paidOn: string) => {
  const r = await as(o, (tx) => recordPayment(tx, invoiceId, { paidOn, method: "VIREMENT", amountCents: cents }, o.adminId));
  if ("error" in r) throw new Error(r.error);
  return r.id;
};
const recette = (over: Partial<ReceiptInput> = {}): ReceiptInput => ({ kind: "RECETTE", receivedOn: "2026-10-20", amountCents: 2_500, method: "ESPECES", nature: "BIEN", clientLabel: "Client de passage", invoiceId: null, reference: null, ...over });
const add = (o: SeededOrg, input: ReceiptInput, today = TODAY) => as(o, (tx) => addReceipt(tx, input, o.adminId, today));
const ledger = async (o: SeededOrg, year = 2026): Promise<LedgerDto> => {
  const l = await as(o, (tx) => listLedger(tx, year));
  if ("error" in l) throw new Error(l.error);
  return l;
};

describe("livre des recettes", () => {
  it("reprend paiements, annulations, recettes et remboursements dans l'ordre des dates, avec les totaux", async () => {
    const O = await microOrg("LivreOrdre");
    const inv = await issuedInvoice(O, [bien(10_000), service(5_000)]);
    expect(inv.ttc).toBe(15_000);
    const p1 = await pay(O, inv.id, 6_000, "2026-11-10");
    await pay(O, inv.id, 9_000, "2026-10-05");
    expect(await as(O, (tx) => cancelPayment(tx, inv.id, p1, O.adminId))).toBe("OK");
    const r = await add(O, recette());
    if ("error" in r) throw new Error(r.error);
    const refund = await add(O, recette({ kind: "REMBOURSEMENT", invoiceId: inv.id, amountCents: 1_000, receivedOn: "2026-12-01", method: "VIREMENT" }));
    expect(refund).toHaveProperty("id");

    const l = await ledger(O);
    expect(l.rows.map((x) => [x.date, x.source, x.amountCents])).toEqual([
      ["2026-10-05", "PAIEMENT", 9_000],
      ["2026-10-20", "RECETTE", 2_500],
      ["2026-11-10", "PAIEMENT", 6_000],
      ["2026-11-10", "PAIEMENT", -6_000],
      ["2026-12-01", "REMBOURSEMENT", -1_000],
    ]);
    expect(l.rows[0]!.invoiceNumber).toBe(inv.number);
    expect(l.rows[0]!.clientLabel).toBe("M. Hoarau");
    expect(l.rows[1]!.cancellable).toBe(true);
    expect(l.quarters.find((q) => q.key === "2026-T4")!.amountCents).toBe(10_500);
    expect(l.months.find((m) => m.key === "2026-10")!.amountCents).toBe(11_500);
    expect(l.total.amountCents).toBe(10_500);
    // Franchise : la base est le montant encaissé ; parts vente + service = montant, au centime.
    for (const row of l.rows) expect(row.byNature.BIEN + row.byNature.SERVICE).toBe(row.baseCents);
    expect(await ledger(O, 2025)).toMatchObject({ rows: [], total: { amountCents: 0 } });
  });

  it("annuler une recette ajoute une ligne négative, une seule fois", async () => {
    const O = await microOrg("LivreAnnul");
    const r = await add(O, recette({ amountCents: 4_200 }));
    if ("error" in r) throw new Error(r.error);
    expect(await as(O, (tx) => cancelReceipt(tx, r.id, O.adminId))).toBe("OK");
    expect(await as(O, (tx) => cancelReceipt(tx, r.id, O.adminId))).toBe("DEJA_ANNULEE");
    const l = await ledger(O);
    expect(l.rows.map((x) => x.amountCents)).toEqual([4_200, -4_200]);
    expect(l.rows.map((x) => x.cancellable)).toEqual([false, false]);
    expect(l.rows[1]!.cancelsId).toBe(r.id);
    expect(l.total.amountCents).toBe(0);
    // L'écriture d'annulation elle-même ne s'annule pas.
    expect(await as(O, (tx) => cancelReceipt(tx, l.rows[1]!.id, O.adminId))).toBe("INTROUVABLE");
  });

  it("recette sans facture avec TVA (3c) : taux obligatoire et confirmé ; livre et URSSAF en HT", async () => {
    const O = await microOrg("LivreTva", { chargesVat: "YES", vatRates: [2_000, 1_000] });
    expect(await add(O, recette({ amountCents: 12_000 }))).toEqual({ error: "TAUX_REQUIS" });
    expect(await add(O, recette({ amountCents: 12_000, vatBp: 550 }))).toEqual({ error: "TAUX_NON_CONFIRME" });
    const r = await add(O, recette({ amountCents: 12_000, vatBp: 2_000, receivedOn: "2026-10-20" }));
    if ("error" in r) throw new Error(r.error);
    expect(await as(O, (tx) => cancelReceipt(tx, r.id, O.adminId))).toBe("OK");
    await add(O, recette({ amountCents: 12_000, vatBp: 2_000, receivedOn: "2026-10-21" }));
    const l = await ledger(O);
    expect(l.rows.map((x) => [x.amountCents, x.baseCents, x.byNature.BIEN])).toEqual([
      [12_000, 10_000, 10_000],
      [-12_000, -10_000, -10_000],
      [12_000, 10_000, 10_000],
    ]);
    const d = await as(O, (tx) => getDeclaration(tx, null, TODAY));
    if ("error" in d || "error" in d.figures) throw new Error("déclaration attendue");
    expect(d.figures.caByActivity.find((a) => a.activity === "VENTE")?.exactCents).toBe(10_000);
    // Remboursement : la facture décide, aucun taux à donner. Franchise : aucun taux.
    expect(await add(O, recette({ kind: "REMBOURSEMENT", invoiceId: crypto.randomUUID(), vatBp: 2_000 }))).toEqual({ error: "TAUX_INTERDIT" });
    const F0 = await microOrg("LivreFranchiseTaux");
    expect(await add(F0, recette({ vatBp: 2_000 }))).toEqual({ error: "TAUX_INTERDIT" });
  });

  it("recette en franchise : montant inchangé ; règles de date et de facture", async () => {
    const O = await microOrg("LivreFranchise");
    await add(O, recette({ amountCents: 12_000 }));
    expect((await ledger(O)).rows.map((x) => x.baseCents)).toEqual([12_000]);
    const F = await microOrg("LivreRegles");
    expect(await add(F, recette({ receivedOn: "2026-12-14" }))).toEqual({ error: "DATE_FUTURE" });
    expect(await add(F, recette({ kind: "REMBOURSEMENT" }))).toEqual({ error: "FACTURE_ATTENDUE" });
    expect(await add(F, recette({ invoiceId: crypto.randomUUID() }))).toEqual({ error: "FACTURE_INTERDITE" });
    expect(await add(F, recette({ kind: "REMBOURSEMENT", invoiceId: crypto.randomUUID() }))).toEqual({ error: "FACTURE_INTROUVABLE" });
  });

  it("un remboursement ne dépasse jamais ce qui a été encaissé sur la facture", async () => {
    const O = await microOrg("LivreRembourse");
    const inv = await issuedInvoice(O, [service(10_000)]);
    await pay(O, inv.id, 4_000, "2026-11-02");
    const refund = (cents: number) => add(O, recette({ kind: "REMBOURSEMENT", invoiceId: inv.id, amountCents: cents, receivedOn: "2026-12-01" }));
    expect(await refund(4_001)).toEqual({ error: "REMBOURSEMENT_TROP_GRAND" });
    const r = await refund(3_000);
    if ("error" in r) throw new Error(r.error);
    expect(await refund(1_001)).toEqual({ error: "REMBOURSEMENT_TROP_GRAND" });
    // Un remboursement annulé libère son montant.
    expect(await as(O, (tx) => cancelReceipt(tx, r.id, O.adminId))).toBe("OK");
    expect(await refund(4_000)).toHaveProperty("id");
  });

  it("une entreprise qui n'est pas micro n'a pas de livre", async () => {
    const O = await microOrg("PasMicro", { micro: false });
    expect(await as(O, (tx) => listLedger(tx, 2026))).toEqual({ error: "PAS_MICRO" });
    expect(await add(O, recette())).toEqual({ error: "PAS_MICRO" });
    expect(await as(O, (tx) => getThresholds(tx, TODAY))).toEqual({ error: "PAS_MICRO" });
    expect(await as(O, (tx) => getDeclaration(tx, null, TODAY))).toEqual({ error: "PAS_MICRO" });
  });

  it("isolation : une entreprise ne voit ni n'annule les écritures de l'autre", async () => {
    const A = await microOrg("LivreIsoA");
    const B = await microOrg("LivreIsoB");
    const r = await add(A, recette());
    if ("error" in r) throw new Error(r.error);
    expect((await ledger(B)).rows).toEqual([]);
    expect(await as(B, (tx) => cancelReceipt(tx, r.id, B.adminId))).toBe("INTROUVABLE");
    expect((await ledger(A)).rows).toHaveLength(1);
    // Un remboursement sur la facture d'une autre entreprise : facture introuvable.
    const inv = await issuedInvoice(A, [service(5_000)]);
    await pay(A, inv.id, 5_000, "2026-11-02");
    expect(await add(B, recette({ kind: "REMBOURSEMENT", invoiceId: inv.id, amountCents: 100 }))).toEqual({ error: "FACTURE_INTROUVABLE" });
  });

  it("Review Focus 4 : facture mixte en acompte + solde, payée en plusieurs fois : parts vente + service = encaissé, au centime", async () => {
    const O = await microOrg("LivreMixte");
    const item = await as(O, (tx) => createCatalogItem(tx, { kind: "ARTICLE", label: `Chauffe-eau ${crypto.randomUUID().slice(0, 8)}`, reference: null, unit: "PIECE", unitPriceCents: 33_333, vatCategory: "NORMAL", purchasePriceCents: null }, O.adminId));
    if ("error" in item) throw new Error(item.error);
    await as(O, (tx) => recordStockMovement(tx, { itemId: item.id, kind: "RECEPTION", qtyMilli: 5_000 }));
    const clientId = await newClient(O);
    const quoteId = await as(O, async (tx) => {
      const d = await createDraft(
        tx,
        {
          clientId,
          site: null,
          note: null,
          validityDays: 30,
          depositBp: 3_000,
          lines: [
            { catalogItemId: item.id, label: "Chauffe-eau", unit: "PIECE", qtyMilli: 1_000, unitPriceCents: 33_333, vatCategory: "NORMAL" },
            { catalogItemId: null, label: "Pose", unit: "HEURE", qtyMilli: 3_000, unitPriceCents: 4_567, vatCategory: "NORMAL" },
          ],
        },
        O.adminId,
      );
      if ("error" in d) throw new Error(d.error);
      const seen = await getQuote(tx, d.id, TODAY);
      const s = await signQuote(tx, d.id, { now: NOW, buildPdf: fakeQuotePdf, seen: { updatedAt: seen!.updatedAt, totalTtcCents: seen!.totalTtcCents } });
      if ("error" in s) throw new Error(s.error);
      await acceptQuote(tx, d.id);
      return d.id;
    });
    const dep = await as(O, (tx) => draftDepositFromQuote(tx, quoteId, O.adminId, TODAY));
    if ("error" in dep) throw new Error(dep.error);
    const depInv = await issue(O, dep.id);
    const bal = await as(O, (tx) => draftFromQuote(tx, quoteId, O.adminId, TODAY));
    if ("error" in bal) throw new Error(String(bal.error));
    const balInv = await issue(O, bal.id);
    expect(depInv.ttc + balInv.ttc).toBe(33_333 + 3 * 4_567);
    await pay(O, dep.id, 3_333, "2026-10-01");
    await pay(O, dep.id, depInv.ttc - 3_333, "2026-10-02");
    await pay(O, bal.id, 7_777, "2026-11-03");
    await pay(O, bal.id, 1_111, "2026-11-04");
    await pay(O, bal.id, balInv.ttc - 8_888, "2026-12-05");
    const l = await ledger(O);
    const sum = (f: (r: LedgerDto["rows"][number]) => number) => l.rows.reduce((t, r) => t + f(r), 0);
    expect(sum((r) => r.amountCents)).toBe(33_333 + 3 * 4_567);
    expect(sum((r) => r.byNature.BIEN + r.byNature.SERVICE)).toBe(33_333 + 3 * 4_567);
    for (const r of l.rows) expect(r.byNature.BIEN + r.byNature.SERVICE).toBe(r.baseCents);
    // Chaque facture, une fois payée, donne exactement ses parts : vente au prorata de ses lignes.
    const depBien = l.rows.filter((r) => r.invoiceId === dep.id).reduce((t, r) => t + r.byNature.BIEN, 0);
    expect(depBien).toBe(Math.round((depInv.ttc * 33_333) / (33_333 + 3 * 4_567)));
  });

  it("Review Focus 5 : franchise puis « je facture la TVA » : avant en TTC, après en HT", async () => {
    const O = await microOrg("LivreBascule", { chargesVat: "NO" });
    const before = await issuedInvoice(O, [service(10_000)]);
    await pay(O, before.id, before.ttc, "2026-09-10");
    await confirm(O, { chargesVat: "YES" });
    const after = await issuedInvoice(O, [service(10_000)]);
    expect(after.ttc).toBe(12_000);
    await pay(O, after.id, after.ttc, "2026-11-10");
    const l = await ledger(O);
    expect(l.rows.map((r) => [r.amountCents, r.baseCents])).toEqual([
      [10_000, 10_000],
      [12_000, 10_000],
    ]);
  });
});

describe("déclaration URSSAF", () => {
  it("chiffres recalculés par le serveur, figés au clic, une seule fois par période terminée", async () => {
    const O = await microOrg("DeclFige", { rhythm: "TRIMESTRIELLE" });
    const inv = await issuedInvoice(O, [bien(10_000), service(5_000)]);
    await pay(O, inv.id, 15_000, "2026-10-05");
    const cur = await as(O, (tx) => getDeclaration(tx, null, TODAY));
    if ("error" in cur) throw new Error(cur.error);
    expect(cur.period).toEqual({ start: "2026-10-01", end: "2026-12-31", dueOn: "2027-01-31" });
    expect(cur.ended).toBe(false);
    expect(cur.declared).toBeNull();
    if ("error" in cur.figures) throw new Error(cur.figures.error);
    expect(cur.figures.caByActivity).toEqual([
      { activity: "VENTE", exactCents: 10_000, roundedEuros: 100 },
      { activity: "SERVICES_BIC", exactCents: 5_000, roundedEuros: 50 },
    ]);
    // Vente 12,30 % + services 21,20 % + formation artisan 0,30 % du total.
    expect(cur.figures.totalCents).toBe(1_230 + 1_060 + 45);
    expect(await as(O, (tx) => recordDeclaration(tx, "2026-10-01", O.adminId, TODAY))).toEqual({ error: "PERIODE_NON_TERMINEE" });

    const rec = await as(O, (tx) => recordDeclaration(tx, "2026-10-01", O.adminId, "2027-01-05"));
    if ("error" in rec) throw new Error(rec.error);
    expect(rec.figures).toEqual(cur.figures);
    const stored = await owner.db.execute<{ figures: unknown; declared_on: string }>(sql`select figures, declared_on::text from urssaf_declarations where id = ${rec.id}`);
    expect(stored[0]!.figures).toEqual(cur.figures);
    expect(stored[0]!.declared_on).toBe("2027-01-05");
    expect(await as(O, (tx) => recordDeclaration(tx, "2026-10-01", O.adminId, "2027-01-06"))).toEqual({ error: "DEJA_DECLAREE" });
    const again = await as(O, (tx) => getDeclaration(tx, "2026-10-01", "2027-01-06"));
    if ("error" in again) throw new Error(again.error);
    expect(again.declared).toEqual({ declaredOn: "2027-01-05", figures: cur.figures });
    expect(await as(O, (tx) => getDeclaration(tx, "2026-10-02", TODAY))).toEqual({ error: "PERIODE_INVALIDE" });
  });

  it("périodes terminées avec encaissements et non notées : listées (ambre)", async () => {
    const O = await microOrg("DeclAmbre", { rhythm: "MENSUELLE" });
    await add(O, recette({ receivedOn: "2026-09-15" }));
    await add(O, recette({ receivedOn: "2026-11-15" }));
    await add(O, recette({ receivedOn: "2026-12-02" }));
    await as(O, (tx) => recordDeclaration(tx, "2026-09-01", O.adminId, TODAY));
    const d = await as(O, (tx) => getDeclaration(tx, null, TODAY));
    if ("error" in d) throw new Error(d.error);
    expect(d.undeclared.map((p) => p.start)).toEqual(["2026-11-01"]);
  });

  it("sans rythme de déclaration confirmé : réglages incomplets", async () => {
    const O = await microOrg("DeclSansRythme", { rhythm: null });
    expect(await as(O, (tx) => getDeclaration(tx, null, TODAY))).toEqual({ error: "REGLAGES_INCOMPLETS" });
  });

  it("Review Focus 1 : paiement annulé puis refait le mois suivant : chacun compte dans sa période", async () => {
    const O = await microOrg("DeclRefait", { rhythm: "MENSUELLE", second: null });
    const inv = await issuedInvoice(O, [service(20_000)]);
    const p = await pay(O, inv.id, 20_000, "2026-10-28");
    await as(O, (tx) => cancelPayment(tx, inv.id, p, O.adminId));
    await pay(O, inv.id, 20_000, "2026-11-03");
    const ca = async (start: string) => {
      const d = await as(O, (tx) => getDeclaration(tx, start, TODAY));
      if ("error" in d || "error" in d.figures) throw new Error("déclaration");
      return d.figures.caByActivity.reduce((t, a) => t + a.exactCents, 0);
    };
    expect(await ca("2026-10-01")).toBe(0);
    expect(await ca("2026-11-01")).toBe(20_000);
    expect((await ledger(O)).total.baseCents).toBe(20_000);
  });

  it("Review Focus 2 : chaque encaissement au taux de sa date (pas de taux connu en 2025)", async () => {
    const O = await microOrg("DeclTauxDate", { rhythm: "MENSUELLE" });
    await add(O, recette({ receivedOn: "2025-12-20" }));
    const old = await as(O, (tx) => getDeclaration(tx, "2025-12-01", TODAY));
    if ("error" in old) throw new Error(old.error);
    expect(old.figures).toMatchObject({ error: "TAUX_MANQUANT", date: "2025-12-20" });
    expect(await as(O, (tx) => recordDeclaration(tx, "2025-12-01", O.adminId, TODAY))).toEqual({ error: "TAUX_MANQUANT" });
  });
});

describe("seuils", () => {
  it("cumul de l'année = base du livre ; activité mixte : jauges globale et services", async () => {
    const O = await microOrg("Seuils");
    const inv = await issuedInvoice(O, [bien(10_000), service(5_000)]);
    await pay(O, inv.id, 15_000, "2026-10-05");
    await add(O, recette({ receivedOn: "2025-06-01" }));
    const t = await as(O, (tx) => getThresholds(tx, TODAY));
    if ("error" in t) throw new Error(t.error);
    expect(t.year).toBe(2026);
    expect(t.chargesVat).toBe(false);
    const g = (family: string, scope: string) => t.gauges.find((x) => x.family === family && x.scope === scope)!;
    expect(g("TVA", "GLOBAL").cumulCents).toBe(15_000);
    expect(g("TVA", "SERVICES").cumulCents).toBe(5_000);
    expect(g("TVA", "GLOBAL").baseLimitCents).toBe(8_500_000);
    expect(g("TVA", "SERVICES").majoreLimitCents).toBe(4_125_000);
    expect(g("MICRO", "GLOBAL").baseLimitCents).toBe(20_310_000);
    expect(t.thresholds.every((x) => x.territory === "FR_METRO" && x.sourceUrl.startsWith("https://"))).toBe(true);
  });
});

describe("corrections de la relecture (T2.4 étape 1)", () => {
  it("annuler un paiement déjà remboursé est refusé : l'encaissé de la facture ne devient jamais négatif", async () => {
    const O = await microOrg("RelPaiementRembourse", { second: null });
    const inv = await issuedInvoice(O, [service(10_000)]);
    const p = await pay(O, inv.id, 10_000, "2026-11-05");
    const r = await add(O, recette({ kind: "REMBOURSEMENT", receivedOn: "2026-11-10", amountCents: 10_000, nature: "SERVICE", invoiceId: inv.id }));
    if ("error" in r) throw new Error(r.error);
    expect(await as(O, (tx) => cancelPayment(tx, inv.id, p, O.adminId))).toBe("REMBOURSEMENT_A_ANNULER");
    expect((await ledger(O)).total.amountCents).toBe(0);
    // Le remboursement annulé d'abord, le paiement peut l'être ensuite.
    expect(await as(O, (tx) => cancelReceipt(tx, r.id, O.adminId))).toBe("OK");
    expect(await as(O, (tx) => cancelPayment(tx, inv.id, p, O.adminId))).toBe("OK");
  });

  it("période déclarée dont le livre a changé ensuite : signalée avec l'écart", async () => {
    const O = await microOrg("RelDeclChange", { rhythm: "MENSUELLE" });
    await add(O, recette({ receivedOn: "2026-10-10", amountCents: 420_000 }));
    await as(O, (tx) => recordDeclaration(tx, "2026-10-01", O.adminId, TODAY));
    const same = await as(O, (tx) => getDeclaration(tx, "2026-10-01", TODAY));
    if ("error" in same) throw new Error(same.error);
    expect(same.changedSinceDeclared).toBe(false);
    await add(O, recette({ receivedOn: "2026-10-20", amountCents: 30_000 }));
    const d = await as(O, (tx) => getDeclaration(tx, "2026-10-01", TODAY));
    if ("error" in d) throw new Error(d.error);
    expect(d.changedSinceDeclared).toBe(true);
  });

  it("rythme changé : une déclaration d'un mois ne passe pas pour celle du trimestre, et couvre ce mois seulement", async () => {
    const O = await microOrg("RelRythme", { rhythm: "MENSUELLE" });
    await add(O, recette({ receivedOn: "2026-01-10" }));
    await add(O, recette({ receivedOn: "2026-02-10" }));
    await as(O, (tx) => recordDeclaration(tx, "2026-01-01", O.adminId, TODAY));
    await confirm(O, { rhythm: "TRIMESTRIELLE" });
    const q1 = await as(O, (tx) => getDeclaration(tx, "2026-01-01", TODAY));
    if ("error" in q1) throw new Error(q1.error);
    expect(q1.declared).toBeNull();
    expect(q1.undeclared.map((p) => p.start)).toContain("2026-01-01");
    // Trimestre déclaré, puis retour au mois : février est couvert par le trimestre.
    const O2 = await microOrg("RelRythme2", { rhythm: "TRIMESTRIELLE" });
    await add(O2, recette({ receivedOn: "2026-02-10" }));
    await as(O2, (tx) => recordDeclaration(tx, "2026-01-01", O2.adminId, TODAY));
    await confirm(O2, { rhythm: "MENSUELLE" });
    const feb = await as(O2, (tx) => getDeclaration(tx, "2026-02-01", TODAY));
    if ("error" in feb) throw new Error(feb.error);
    expect(feb.undeclared.map((p) => p.start)).not.toContain("2026-02-01");
  });

  it("mois sans aucun encaissement depuis l'arrivée dans Timbak : à déclarer quand même (déclaration à zéro)", async () => {
    const O = await microOrg("RelZero", { rhythm: "MENSUELLE" });
    await confirm(O, { rhythm: "MENSUELLE", at: "2026-08-10" });
    const d = await as(O, (tx) => getDeclaration(tx, null, TODAY));
    if ("error" in d) throw new Error(d.error);
    expect(d.undeclared.map((p) => p.start)).toEqual(["2026-08-01", "2026-09-01", "2026-10-01", "2026-11-01"]);
  });

  it("seuil de base franchi l'an dernier : signalé après le 1er janvier", async () => {
    const O = await microOrg("RelReport", { second: null });
    await add(O, recette({ receivedOn: "2026-06-01", amountCents: 3_800_000, nature: "SERVICE" }), "2026-06-01");
    const t = await as(O, (tx) => getThresholds(tx, "2027-01-05"));
    if ("error" in t) throw new Error(t.error);
    expect(t.gauges.find((g) => g.family === "TVA")!.level).toBe("OK");
    expect(t.lastYearExceeded).toEqual([{ family: "TVA", scope: "SERVICES", level: "DEPASSE_BASE" }]);
    const none = await as(O, (tx) => getThresholds(tx, "2026-12-13"));
    if ("error" in none) throw new Error(none.error);
    expect(none.lastYearExceeded).toEqual([]);
  });

  it("une période passée se calcule avec les réglages en vigueur à sa fin, pas ceux d'aujourd'hui", async () => {
    // Aujourd'hui : impôt payé avec les cotisations ; au 30/09 : non (confirmation du 01/06).
    const O = await microOrg("RelReglagesDate", { rhythm: "TRIMESTRIELLE", second: null, vl: true });
    await confirm(O, { rhythm: "TRIMESTRIELLE", second: null, vl: false, at: "2026-06-01" });
    await add(O, recette({ receivedOn: "2026-08-10", amountCents: 100_000, nature: "SERVICE" }));
    await add(O, recette({ receivedOn: "2026-12-10", amountCents: 100_000, nature: "SERVICE" }));
    const q3 = await as(O, (tx) => getDeclaration(tx, "2026-07-01", TODAY));
    if ("error" in q3 || "error" in q3.figures) throw new Error("déclaration");
    expect(q3.figures.contributions.map((c) => c.kind)).not.toContain("VL_MICRO");
    const q4 = await as(O, (tx) => getDeclaration(tx, "2026-10-01", TODAY));
    if ("error" in q4 || "error" in q4.figures) throw new Error("déclaration");
    expect(q4.figures.contributions.map((c) => c.kind)).toContain("VL_MICRO");
  });
});
