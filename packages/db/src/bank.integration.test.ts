import type { FrozenInvoice, InvoiceDraftInput, ParsedLine } from "@timbak/shared";
import { afterAll, describe, expect, it } from "vitest";
import { commitImport, createAccount, getAvailable, listAccounts, listMatched, listToMatch, markUrssafPaid, markVatPaidUntil, matchLine, previewImport, unmatch, withdrawImport, type ParsedStatement } from "./bank.js";
import { claimOutgoing, getFrozenInvoice, queueOutgoing, settleOutgoing } from "./einvoice-outgoing.js";
import { cancelPayment, recordPayment } from "./invoice-payments.js";
import { putInvoiceSettings } from "./invoice-settings.js";
import { correctInvoice, createInvoiceDraft, getInvoice, issueInvoice } from "./invoices.js";
import { listLedger, recordDeclaration } from "./micro.js";
import { withOrgContext, type OrgContext } from "./org-context.js";
import { createClient } from "./quotes.js";
import { organizationTaxSettings } from "./schema/index.js";
import { appDb, countAs, ownerDb, seedQuoteReadyOrg, type SeededOrg } from "./test-helpers.js";

/* T2.4 étape 2 (ADR-031) — Ma banque : import, doublons, pointage, dépointage, disponible net, en base. */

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
async function org(label: string, v: { micro: boolean; chargesVat: "YES" | "NO" }): Promise<SeededOrg> {
  const o = await seedQuoteReadyOrg(owner, label);
  await owner.db.insert(organizationTaxSettings).values({
    organizationId: o.orgId,
    territory: "FR_METRO",
    isMicro: v.micro,
    microActivity: v.micro ? "SERVICES_BIC" : null,
    cfpCategory: v.micro ? "ARTISAN" : null,
    vlOption: v.micro ? false : null,
    activityStart: v.micro ? "2026-09-01" : null,
    chargesVat: v.chargesVat,
    confirmedRates: [],
    confirmedBy: o.adminId,
    declarationPeriod: v.micro ? "MENSUELLE" : null,
    secondMicroActivity: null,
    confirmedAt: new Date(Date.now() + 1000 * tick++),
  });
  await as(o, (tx) =>
    putInvoiceSettings(tx, { paymentDays: 30, latePenaltyText: "Pénalités de retard : trois fois le taux d'intérêt légal", discountText: "néant", vatNumber: "FR83404833048", vatNumberConfirmed: true, shareCapitalCents: null, registration: null, vatOnDebits: false, approvedCenter: false }),
  );
  return o;
}

const service = (cents: number) => ({ catalogItemId: null, label: "Pose", unit: "HEURE" as const, qtyMilli: 1_000, unitPriceCents: cents, vatCategory: "NORMAL" as const, nature: "SERVICE" as const });
const bien = (cents: number) => ({ catalogItemId: null, label: "Fourniture", unit: "PIECE" as const, qtyMilli: 1_000, unitPriceCents: cents, vatCategory: "NORMAL" as const, nature: "BIEN" as const });

async function issuedInvoice(o: SeededOrg, lines: InvoiceDraftInput["lines"], clientName = "M. Hoarau") {
  return as(o, async (tx) => {
    const c = await createClient(tx, { name: clientName, email: null, phone: null, addressLine1: "12 chemin des Barreaux", addressLine2: null, postalCode: "97460", city: "Saint-Paul", kind: "PROFESSIONNEL", siren: "732829320" }, o.adminId);
    const d = await createInvoiceDraft(tx, { clientId: c.id, site: null, operationDate: "2026-12-01", purchaseOrder: null, paymentDays: 30, note: null, lines }, o.adminId);
    if ("error" in d) throw new Error(d.error);
    const seen = await getInvoice(tx, d.id, TODAY);
    const r = await issueInvoice(tx, d.id, { now: new Date("2026-12-01T10:00:00Z"), userId: o.adminId, seen: { updatedAt: seen!.updatedAt, totalTtcCents: seen!.totalTtcCents }, buildPdf: fakePdf });
    if ("error" in r) throw new Error(String(r.error));
    const after = await getInvoice(tx, d.id, TODAY);
    return { id: d.id, number: r.number, ttc: after!.totalTtcCents };
  });
}

const L = (operationOn: string, label: string, amountCents: number, bankRef: string | null = null): ParsedLine => ({ operationOn, label, amountCents, bankRef });
const stmt = (format: ParsedStatement["format"], lines: ParsedLine[], period: { start: string; end: string }, balance: ParsedStatement["balance"] = null): ParsedStatement => ({ format, lines, period, balance });

async function account(o: SeededOrg, name = "Compte pro") {
  return (await as(o, (tx) => createAccount(tx, { name, last4: "5678" }, o.adminId))).id;
}
async function importOk(o: SeededOrg, acc: string, s: ParsedStatement) {
  const r = await as(o, (tx) => commitImport(tx, acc, s, o.adminId));
  if ("error" in r) throw new Error(r.error);
  return r;
}
const lineIdOf = async (o: SeededOrg, label: string) => (await as(o, (tx) => listToMatch(tx))).find((l) => l.label === label)!.id;
const match = async (o: SeededOrg, lineId: string, choice: Parameters<typeof matchLine>[2]) => {
  const r = await as(o, (tx) => matchLine(tx, lineId, choice, o.adminId, TODAY));
  if ("error" in r) throw new Error(r.error);
  return r.matchId;
};

describe("import et doublons au réimport", () => {
  it("CSV qui chevauche le précédent, deux opérations identiques le même jour : ni fusionnées ni doublées, une 3e est ajoutée (Review Focus 1)", async () => {
    const O = await org("BanqueCsv", { micro: true, chargesVat: "NO" });
    const acc = await account(O);
    const first = stmt("CSV", [L("2026-12-01", "CB BOULANGERIE", -350), L("2026-12-01", "CB BOULANGERIE", -350), L("2026-12-02", "VIR CLIENT", 10_000)], { start: "2026-12-01", end: "2026-12-02" }, { cents: 50_000, on: "2026-12-02" });
    expect(await importOk(O, acc, first)).toMatchObject({ added: 3, skipped: 0 });
    const second = stmt("CSV", [L("2026-12-01", "CB BOULANGERIE", -350), L("2026-12-01", "CB BOULANGERIE", -350), L("2026-12-01", "CB BOULANGERIE", -350), L("2026-12-02", "VIR CLIENT", 10_000), L("2026-12-03", "VIR AUTRE", 2_000)], { start: "2026-12-01", end: "2026-12-03" });
    expect(await as(O, (tx) => previewImport(tx, acc, second))).toMatchObject({ add: [L("2026-12-01", "CB BOULANGERIE", -350), L("2026-12-03", "VIR AUTRE", 2_000)] });
    expect(await importOk(O, acc, second)).toMatchObject({ added: 2, skipped: 3 });
    expect(await countAs(owner, "bank_lines", `organization_id = '${O.orgId}' and label = 'CB BOULANGERIE'`)).toBe(3);
    // Le même fichier une 3e fois : rien à importer (pas de solde).
    expect(await as(O, (tx) => commitImport(tx, acc, second, O.adminId))).toEqual({ error: "RIEN_A_IMPORTER" });
  });

  it("PDF puis CSV de la même période : jours intérieurs ignorés, jours de bord comparés sur date + montant (Review Focus 2)", async () => {
    const O = await org("BanquePdfCsv", { micro: true, chargesVat: "NO" });
    const acc = await account(O);
    await importOk(O, acc, stmt("PDF", [L("2026-11-01", "PRLV SFR", -2_999), L("2026-11-15", "VIR M HOAREAU", 45_000), L("2026-11-30", "CB GARAGE", -7_000)], { start: "2026-11-01", end: "2026-11-30" }, { cents: 100_000, on: "2026-11-30" }));
    const csv = stmt(
      "CSV",
      [L("2026-11-01", "PRELEVEMENT SFR MOBILE", -2_999), L("2026-11-15", "VIREMENT DE M HOAREAU", 45_000), L("2026-11-30", "PAIEMENT CB GARAGE", -7_000), L("2026-11-30", "VIR TARDIF", 1_500), L("2026-12-01", "VIR DECEMBRE", 800)],
      { start: "2026-11-01", end: "2026-12-01" },
    );
    const r = await importOk(O, acc, csv);
    expect(r).toMatchObject({ added: 2, skipped: 3 });
    const labels = (await as(O, (tx) => listToMatch(tx))).map((l) => l.label).sort();
    expect(labels).toEqual(["VIR DECEMBRE", "VIR M HOAREAU", "VIR TARDIF"]);
  });

  it("deux imports simultanés du même fichier : les lignes n'arrivent qu'une fois", async () => {
    const O = await org("BanqueConcurrence", { micro: true, chargesVat: "NO" });
    const acc = await account(O);
    const s = stmt("OFX", [L("2026-12-01", "VIR A", 1_000, "FIT1"), L("2026-12-02", "VIR B", 2_000, "FIT2")], { start: "2026-12-01", end: "2026-12-02" }, { cents: 3_000, on: "2026-12-02" });
    const both = await Promise.all([as(O, (tx) => commitImport(tx, acc, s, O.adminId)), as(O, (tx) => commitImport(tx, acc, s, O.adminId))]);
    expect(both.map((b) => ("error" in b ? 0 : b.added)).sort()).toEqual([0, 2]);
    expect(await countAs(owner, "bank_lines", `organization_id = '${O.orgId}'`)).toBe(2);
  });

  it("retirer un import : refusé s'il a une opération pointée ; sinon ses lignes disparaissent et son jour est libéré", async () => {
    const O = await org("BanqueRetrait", { micro: true, chargesVat: "NO" });
    const acc = await account(O);
    const s = stmt("CSV", [L("2026-12-05", "VIR PERSO", 30_000)], { start: "2026-12-05", end: "2026-12-05" });
    const imp = await importOk(O, acc, s);
    const m = await match(O, await lineIdOf(O, "VIR PERSO"), { kind: "IGNOREE" });
    expect(await as(O, (tx) => withdrawImport(tx, imp.importId, O.adminId))).toBe("LIGNES_POINTEES");
    expect(await as(O, (tx) => unmatch(tx, m, O.adminId))).toBe("OK");
    expect(await as(O, (tx) => withdrawImport(tx, imp.importId, O.adminId))).toBe("OK");
    expect(await as(O, (tx) => withdrawImport(tx, imp.importId, O.adminId))).toBe("DEJA_RETIRE");
    expect(await as(O, (tx) => listToMatch(tx))).toEqual([]);
    expect(await importOk(O, acc, s)).toMatchObject({ added: 1 });
  });
});

describe("pointage en 1 clic", () => {
  it("« Noter le paiement » crée le paiement (date de l'opération, virement, au plus le reste) visible dans le livre ; dépointer l'annule", async () => {
    const O = await org("BanquePaiement", { micro: true, chargesVat: "NO" });
    const inv = await issuedInvoice(O, [service(45_000)]);
    const acc = await account(O);
    await importOk(O, acc, stmt("CSV", [L("2026-12-12", `VIR M HOAREAU FACTURE ${inv.number}`, 50_000)], { start: "2026-12-12", end: "2026-12-12" }));
    const [line] = await as(O, (tx) => listToMatch(tx));
    expect(line!.proposal).toMatchObject({ kind: "PAIEMENT_CREE", reason: "NUMERO", invoiceId: inv.id, amountCents: 45_000 });
    expect(await as(O, (tx) => matchLine(tx, line!.id, { kind: "PAIEMENT_CREE", invoiceId: inv.id, amountCents: 50_000 }, O.adminId, TODAY))).toEqual({ error: "MONTANT_INVALIDE" });
    const m = await match(O, line!.id, { kind: "PAIEMENT_CREE", invoiceId: inv.id, amountCents: 45_000 });
    expect(await as(O, (tx) => matchLine(tx, line!.id, { kind: "IGNOREE" }, O.adminId, TODAY))).toEqual({ error: "DEJA_POINTEE" });
    const detail = await as(O, (tx) => getInvoice(tx, inv.id, TODAY));
    expect(detail).toMatchObject({ paidCents: 45_000, state: "PAYEE" });
    expect(detail!.payments[0]).toMatchObject({ paidOn: "2026-12-12", method: "VIREMENT", note: "Pointé sur le relevé" });
    const ledger = await as(O, (tx) => listLedger(tx, 2026));
    if ("error" in ledger) throw new Error(ledger.error);
    expect(ledger.rows.map((r) => [r.date, r.amountCents])).toEqual([["2026-12-12", 45_000]]);
    expect(await as(O, (tx) => listToMatch(tx))).toEqual([]);
    expect(await as(O, (tx) => listMatched(tx))).toMatchObject([{ matchId: m, kind: "PAIEMENT_CREE", invoiceNumber: inv.number }]);

    // Côté facture, « Annuler ce paiement » est refusé : on dépointe dans Ma banque.
    expect(await as(O, (tx) => cancelPayment(tx, inv.id, detail!.payments[0]!.id, O.adminId))).toBe("POINTE_SUR_RELEVE");
    expect(await as(O, (tx) => unmatch(tx, m, O.adminId))).toBe("OK");
    expect(await as(O, (tx) => unmatch(tx, m, O.adminId))).toBe("DEJA_ANNULE");
    expect(await as(O, (tx) => getInvoice(tx, inv.id, TODAY))).toMatchObject({ paidCents: 0 });
    expect(await as(O, (tx) => listToMatch(tx))).toHaveLength(1);
  });

  it("paiement déjà noté à la main puis virement importé : « Relier », jamais un 2e paiement ; dépointer laisse le paiement (Review Focus 3)", async () => {
    const O = await org("BanqueRelier", { micro: true, chargesVat: "NO" });
    const inv = await issuedInvoice(O, [service(120_000)], "SARL Bois Doux");
    const p = await as(O, (tx) => recordPayment(tx, inv.id, { paidOn: "2026-12-10", method: "VIREMENT", amountCents: 120_000 }, O.adminId));
    if ("error" in p) throw new Error(p.error);
    const acc = await account(O);
    await importOk(O, acc, stmt("CSV", [L("2026-12-11", "VIR SARL BOIS DOUX", 120_000)], { start: "2026-12-11", end: "2026-12-11" }));
    const [line] = await as(O, (tx) => listToMatch(tx));
    expect(line!.proposal).toEqual({ kind: "PAIEMENT_RELIE", paymentId: p.id, invoiceId: inv.id, invoiceNumber: inv.number, paidOn: "2026-12-10" });
    const m = await match(O, line!.id, { kind: "PAIEMENT_RELIE", paymentId: p.id });
    expect(await countAs(owner, "invoice_payments", `organization_id = '${O.orgId}'`)).toBe(1);
    expect(await as(O, (tx) => unmatch(tx, m, O.adminId))).toBe("OK");
    expect(await as(O, (tx) => getInvoice(tx, inv.id, TODAY))).toMatchObject({ paidCents: 120_000 });
    expect(await countAs(owner, "invoice_payments", `organization_id = '${O.orgId}'`)).toBe(1);
  });

  it("« Corriger cette facture » : le pointage suit le paiement reporté (Review Focus 4)", async () => {
    const O = await org("BanqueCorriger", { micro: false, chargesVat: "YES" });
    const inv = await issuedInvoice(O, [service(10_000)]);
    const acc = await account(O);
    await importOk(O, acc, stmt("CSV", [L("2026-12-05", `VIR ${inv.number}`, inv.ttc)], { start: "2026-12-05", end: "2026-12-05" }));
    const [line] = await as(O, (tx) => listToMatch(tx));
    await match(O, line!.id, { kind: "PAIEMENT_CREE", invoiceId: inv.id, amountCents: inv.ttc });
    const c = await as(O, (tx) => correctInvoice(tx, inv.id, { now: NOW, userId: O.adminId, buildPdf: fakePdf }));
    if ("error" in c) throw new Error(c.error);
    await as(O, async (tx) => {
      const seen = await getInvoice(tx, c.draftId, TODAY);
      const r = await issueInvoice(tx, c.draftId, { now: NOW, userId: O.adminId, seen: { updatedAt: seen!.updatedAt, totalTtcCents: seen!.totalTtcCents }, buildPdf: fakePdf });
      if ("error" in r) throw new Error(String(r.error));
    });
    const matched = await as(O, (tx) => listMatched(tx));
    expect(matched).toHaveLength(1);
    const copy = await as(O, (tx) => getInvoice(tx, c.draftId, TODAY));
    expect(matched[0]).toMatchObject({ id: line!.id, kind: "PAIEMENT_RELIE", invoiceNumber: copy!.number });
    expect(await as(O, (tx) => listToMatch(tx))).toEqual([]);
    // Dépointer le lien reporté laisse le paiement reporté en place.
    expect(await as(O, (tx) => unmatch(tx, matched[0]!.matchId, O.adminId))).toBe("OK");
    expect(await as(O, (tx) => getInvoice(tx, c.draftId, TODAY))).toMatchObject({ paidCents: inv.ttc });
  });

  it("recette sans facture (micro en franchise) : créée par le pointage, annulée en dépointant", async () => {
    const O = await org("BanqueRecette", { micro: true, chargesVat: "NO" });
    const acc = await account(O);
    await importOk(O, acc, stmt("CSV", [L("2026-12-06", "VIR CLIENT DE PASSAGE", 4_000)], { start: "2026-12-06", end: "2026-12-06" }));
    const [line] = await as(O, (tx) => listToMatch(tx));
    expect(line!.proposal).toEqual({ kind: "RECETTE_SANS_FACTURE" });
    const m = await match(O, line!.id, { kind: "RECETTE_SANS_FACTURE", nature: "SERVICE" });
    const l1 = await as(O, (tx) => listLedger(tx, 2026));
    if ("error" in l1) throw new Error(l1.error);
    expect(l1.total.amountCents).toBe(4_000);
    expect(await as(O, (tx) => unmatch(tx, m, O.adminId))).toBe("OK");
    const l2 = await as(O, (tx) => listLedger(tx, 2026));
    if ("error" in l2) throw new Error(l2.error);
    expect(l2.total.amountCents).toBe(0);
  });

  it("sortie : mauvais sens refusé ; URSSAF payée une seule fois par période, avec ou sans opération", async () => {
    const O = await org("BanqueUrssaf", { micro: true, chargesVat: "NO" });
    const inv = await issuedInvoice(O, [service(100_000)]);
    await as(O, (tx) => recordPayment(tx, inv.id, { paidOn: "2026-12-02", method: "VIREMENT", amountCents: 100_000 }, O.adminId));
    const d = await as(O, (tx) => recordDeclaration(tx, "2026-12-01", O.adminId, "2027-01-10"));
    if ("error" in d) throw new Error(d.error);
    const acc = await account(O);
    await importOk(O, acc, stmt("CSV", [L("2026-12-12", "PRLV URSSAF", -Math.round(d.figures.totalCents / 100) * 100), L("2026-12-12", "VIR X", 500)], { start: "2026-12-12", end: "2026-12-12" }));
    const lines = await as(O, (tx) => listToMatch(tx));
    const urssafLine = lines.find((l) => l.label === "PRLV URSSAF")!;
    expect(urssafLine.proposal).toEqual({ kind: "URSSAF", declarationId: d.id, start: "2026-12-01", end: "2026-12-31" });
    expect(await as(O, (tx) => matchLine(tx, lines.find((l) => l.label === "VIR X")!.id, { kind: "URSSAF", declarationId: d.id }, O.adminId, TODAY))).toEqual({ error: "MAUVAIS_SENS" });
    await match(O, urssafLine.id, { kind: "URSSAF", declarationId: d.id });
    expect(await as(O, (tx) => markUrssafPaid(tx, d.id, O.adminId))).toEqual({ error: "DECLARATION_DEJA_PAYEE" });
  });
});

describe("mon disponible, à la date du solde", () => {
  it("micro : solde − cotisations (déclarée non payée + estimée) ; « Déjà payé » la retire ; un paiement après le relevé n'est pas déduit (Review Focus 5)", async () => {
    const O = await org("DispoMicro", { micro: true, chargesVat: "NO" });
    const nov = await issuedInvoice(O, [service(100_000)]);
    await as(O, (tx) => recordPayment(tx, nov.id, { paidOn: "2026-11-10", method: "VIREMENT", amountCents: 100_000 }, O.adminId));
    const d = await as(O, (tx) => recordDeclaration(tx, "2026-11-01", O.adminId, TODAY));
    if ("error" in d) throw new Error(d.error);
    const dec = await issuedInvoice(O, [service(50_000)]);
    await as(O, (tx) => recordPayment(tx, dec.id, { paidOn: "2026-12-05", method: "VIREMENT", amountCents: 20_000 }, O.adminId));
    await as(O, (tx) => recordPayment(tx, dec.id, { paidOn: "2026-12-12", method: "VIREMENT", amountCents: 30_000 }, O.adminId));
    const acc = await account(O);
    await importOk(O, acc, stmt("CSV", [L("2026-12-05", "VIR", 20_000)], { start: "2026-12-05", end: "2026-12-10" }, { cents: 500_000, on: "2026-12-10" }));

    const a = await as(O, (tx) => getAvailable(tx, TODAY));
    expect(a.available).toMatchObject({ bankCents: 500_000, asOf: "2026-12-10", stale: false, vatCents: null });
    expect(a.vat).toBeNull();
    const nov2 = a.urssaf!.periods.find((p) => p.start === "2026-11-01")!;
    const dec2 = a.urssaf!.periods.find((p) => p.start === "2026-12-01")!;
    expect(nov2).toMatchObject({ declarationId: d.id, declaredCents: d.figures.totalCents, paid: false });
    // Décembre : seulement les 200 € encaissés le 05/12 (le paiement du 12/12 est après le relevé du 10/12).
    const rate = d.figures.totalCents / 100_000;
    expect(dec2.declarationId).toBeNull();
    expect(Math.abs(dec2.estimatedCents - Math.round(20_000 * rate))).toBeLessThanOrEqual(1);
    expect(a.urssaf!.cents).toBe(nov2.declaredCents! + dec2.estimatedCents);
    expect(a.available!.availableCents).toBe(500_000 - a.urssaf!.cents);

    const paid = await as(O, (tx) => markUrssafPaid(tx, d.id, O.adminId));
    expect(paid).toHaveProperty("matchId");
    const b = await as(O, (tx) => getAvailable(tx, TODAY));
    expect(b.urssaf!.periods.map((p) => p.start)).toEqual(["2026-12-01"]);
    expect(b.available!.availableCents).toBe(500_000 - dec2.estimatedCents);
    // Annuler « Déjà payé » la fait revenir.
    if ("matchId" in paid) expect(await as(O, (tx) => unmatch(tx, paid.matchId, O.adminId))).toBe("OK");
    expect((await as(O, (tx) => getAvailable(tx, TODAY))).urssaf!.cents).toBe(a.urssaf!.cents);
  });

  it("société qui facture la TVA : TVA des ventes « au plus », biens à la facture, prestations à l'encaissement, jusqu'au solde ; « TVA payée jusqu'au »", async () => {
    const O = await org("DispoSociete", { micro: false, chargesVat: "YES" });
    const goods = await issuedInvoice(O, [bien(100_000)]); // TVA 200 € à la facture (01/12)
    const serv = await issuedInvoice(O, [service(50_000)]); // TVA 100 € à l'encaissement
    await as(O, (tx) => recordPayment(tx, serv.id, { paidOn: "2026-12-04", method: "VIREMENT", amountCents: 30_000 }, O.adminId));
    await as(O, (tx) => recordPayment(tx, serv.id, { paidOn: "2026-12-12", method: "VIREMENT", amountCents: 30_000 }, O.adminId));
    void goods;
    const acc = await account(O);
    expect((await as(O, (tx) => getAvailable(tx, TODAY))).available).toBeNull();
    await importOk(O, acc, stmt("CSV", [L("2026-12-04", "VIR", 30_000)], { start: "2026-12-04", end: "2026-12-10" }, { cents: 400_000, on: "2026-12-10" }));
    const a = await as(O, (tx) => getAvailable(tx, TODAY));
    expect(a.urssaf).toBeNull();
    expect(a.vat).toEqual({ cents: 20_000 + 5_000, paidUntil: null });
    expect(a.available!.availableCents).toBe(400_000 - 25_000);
    await as(O, (tx) => markVatPaidUntil(tx, "2026-12-03", O.adminId, TODAY));
    expect((await as(O, (tx) => getAvailable(tx, TODAY))).vat).toEqual({ cents: 5_000, paidUntil: "2026-12-03" });
    expect(await as(O, (tx) => markVatPaidUntil(tx, "2026-12-20", O.adminId, TODAY))).toEqual({ error: "DATE_FUTURE" });
  });

  it("plusieurs comptes : somme des derniers soldes, à la date du plus ancien ; relevé de plus de 7 jours signalé", async () => {
    const O = await org("DispoComptes", { micro: false, chargesVat: "NO" });
    const a1 = await account(O, "Compte pro");
    const a2 = await account(O, "Livret");
    await importOk(O, a1, stmt("CSV", [L("2026-11-30", "VIR", 100)], { start: "2026-11-30", end: "2026-11-30" }, { cents: 10_000, on: "2026-11-30" }));
    await importOk(O, a1, stmt("CSV", [L("2026-12-09", "VIR", 200)], { start: "2026-12-09", end: "2026-12-09" }, { cents: 20_000, on: "2026-12-09" }));
    await importOk(O, a2, stmt("CSV", [L("2026-12-01", "VIR", 300)], { start: "2026-12-01", end: "2026-12-01" }, { cents: 5_000, on: "2026-12-01" }));
    const a = await as(O, (tx) => getAvailable(tx, TODAY));
    expect(a.available).toMatchObject({ bankCents: 25_000, asOf: "2026-12-01", stale: true, availableCents: 25_000 });
    expect((await as(O, (tx) => listAccounts(tx))).map((x) => x.balance)).toEqual([{ cents: 20_000, on: "2026-12-09" }, { cents: 5_000, on: "2026-12-01" }]);
  });
});

describe("corrections de la revue", () => {
  it("« Déjà payé » et « TVA payée jusqu'au » sans opération sont listés et s'annulent", async () => {
    const O = await org("MarquesSansLigne", { micro: false, chargesVat: "YES" });
    const acc = await account(O);
    await importOk(O, acc, stmt("CSV", [L("2026-12-04", "VIR", 30_000)], { start: "2026-12-04", end: "2026-12-10" }, { cents: 400_000, on: "2026-12-10" }));
    const m = await as(O, (tx) => markVatPaidUntil(tx, "2026-12-09", O.adminId, TODAY));
    if (!("matchId" in m)) throw new Error("TVA");
    const a = await as(O, (tx) => getAvailable(tx, TODAY));
    expect(a.marks).toEqual([{ matchId: m.matchId, kind: "TVA", paidUntil: "2026-12-09", start: null, end: null }]);
    expect(await as(O, (tx) => unmatch(tx, m.matchId, O.adminId))).toBe("OK");
    const b = await as(O, (tx) => getAvailable(tx, TODAY));
    expect(b.marks).toEqual([]);
    expect(b.vat!.paidUntil).toBeNull();
  });

  it("une cotisation payée sur une opération après la date du solde reste déduite", async () => {
    const O = await org("PayeApresSolde", { micro: true, chargesVat: "NO" });
    const nov = await issuedInvoice(O, [service(100_000)]);
    await as(O, (tx) => recordPayment(tx, nov.id, { paidOn: "2026-11-10", method: "VIREMENT", amountCents: 100_000 }, O.adminId));
    const d = await as(O, (tx) => recordDeclaration(tx, "2026-11-01", O.adminId, TODAY));
    if ("error" in d) throw new Error(d.error);
    const old = await account(O, "Livret");
    await importOk(O, old, stmt("CSV", [L("2026-12-01", "VIR", 100)], { start: "2026-12-01", end: "2026-12-01" }, { cents: 10_000, on: "2026-12-01" }));
    const acc = await account(O);
    await importOk(O, acc, stmt("CSV", [L("2026-12-08", "PRLV URSSAF", -d.figures.totalCents)], { start: "2026-12-08", end: "2026-12-08" }, { cents: 500_000, on: "2026-12-08" }));
    const before = await as(O, (tx) => getAvailable(tx, TODAY));
    expect(before.available!.asOf).toBe("2026-12-01");
    const lineId = await lineIdOf(O, "PRLV URSSAF");
    expect(typeof (await match(O, lineId, { kind: "URSSAF", declarationId: d.id }))).toBe("string");
    const after = await as(O, (tx) => getAvailable(tx, TODAY));
    expect(after.urssaf!.cents).toBe(before.urssaf!.cents);
    expect(after.available!.availableCents).toBe(before.available!.availableCents);
  });

  it("plus de 500 sorties ordinaires ne cachent pas un virement reçu plus ancien", async () => {
    const O = await org("BeaucoupDeSorties", { micro: false, chargesVat: "NO" });
    const acc = await account(O);
    const lines = [L("2026-10-01", "VIR ANCIEN CLIENT", 45_000)];
    for (let i = 0; i < 520; i++) lines.push(L(`2026-11-${String(1 + (i % 28)).padStart(2, "0")}`, `CB MAGASIN ${i}`, -100 - i));
    await importOk(O, acc, stmt("CSV", lines, { start: "2026-10-01", end: "2026-11-28" }, { cents: 1_000, on: "2026-11-28" }));
    expect((await as(O, (tx) => listToMatch(tx))).map((l) => l.label)).toEqual(["VIR ANCIEN CLIENT"]);
  });
});

describe("isolation et rôles", () => {
  it("une entreprise ne voit ni ne pointe la banque d'une autre ; le salarié n'y a aucun accès", async () => {
    const A = await org("BanqueIsoA", { micro: true, chargesVat: "NO" });
    const B = await org("BanqueIsoB", { micro: true, chargesVat: "NO" });
    const acc = await account(A);
    await importOk(A, acc, stmt("CSV", [L("2026-12-01", "VIR A", 1_000)], { start: "2026-12-01", end: "2026-12-01" }, { cents: 1_000, on: "2026-12-01" }));
    const lineId = await lineIdOf(A, "VIR A");
    expect(await as(B, (tx) => listAccounts(tx))).toEqual([]);
    expect(await as(B, (tx) => listToMatch(tx))).toEqual([]);
    expect(await as(B, (tx) => matchLine(tx, lineId, { kind: "IGNOREE" }, B.adminId, TODAY))).toEqual({ error: "INTROUVABLE" });
    expect(await as(B, (tx) => commitImport(tx, acc, stmt("CSV", [L("2026-12-02", "X", 1)], { start: "2026-12-02", end: "2026-12-02" }), B.adminId))).toEqual({ error: "INTROUVABLE" });
    expect((await as(B, (tx) => getAvailable(tx, TODAY))).available).toBeNull();

    const field: OrgContext = { orgId: A.orgId, userId: A.fieldId, role: "FIELD" };
    expect(await withOrgContext(app.db, field, (tx) => listAccounts(tx))).toEqual([]);
    expect(await withOrgContext(app.db, field, (tx) => listToMatch(tx))).toEqual([]);
    await expect(withOrgContext(app.db, field, (tx) => createAccount(tx, { name: "Pirate", last4: null }, A.fieldId))).rejects.toThrow();
  });
});

describe("« Encaissée » au pointage (T2.4 étape 3b)", () => {
  it("facture déposée : le pointage met « Encaissée » en file ; le dépointage avant la lecture l'annule", async () => {
    const O = await org("BanqueEncaissee", { micro: true, chargesVat: "NO" });
    const inv = await issuedInvoice(O, [service(30_000)]);
    await as(O, async (tx) => {
      const q = await queueOutgoing(tx, inv.id, O.adminId, NOW);
      if ("error" in q) throw new Error(q.error);
      await claimOutgoing(tx, q.id, NOW);
      expect(await settleOutgoing(tx, q.id, { deposited: { platformId: 7_000_000 + Math.floor(Math.random() * 1_000_000) } }, NOW)).toBe("OK");
    });
    const acc = await account(O);
    await importOk(O, acc, stmt("CSV", [L("2026-12-12", `VIR FACTURE ${inv.number}`, 30_000)], { start: "2026-12-12", end: "2026-12-12" }));
    const [line] = await as(O, (tx) => listToMatch(tx));
    const m = await match(O, line!.id, { kind: "PAIEMENT_CREE", invoiceId: inv.id, amountCents: 30_000 });
    expect(await countAs(owner, "einvoice_payment_reports", `invoice_id = '${inv.id}' and state = 'EN_ATTENTE' and amount_cents = 30000 and paid_on = '2026-12-12'`)).toBe(1);
    expect(await as(O, (tx) => unmatch(tx, m, O.adminId))).toBe("OK");
    expect(await countAs(owner, "einvoice_payment_reports", `invoice_id = '${inv.id}' and state = 'ANNULEE'`)).toBe(1);
  });
});

describe("copie figée pour le dépôt (T2.4 étape 3b)", () => {
  it("l'émission garde la copie qui a servi au PDF, lisible par la tâche de fond, ajout seulement", async () => {
    const O = await org("BanqueFigee", { micro: true, chargesVat: "NO" });
    const inv = await issuedInvoice(O, [service(12_000)]);
    const f = await as(O, (tx) => getFrozenInvoice(tx, inv.id));
    expect(f).toMatchObject({ kind: "FACTURE", number: inv.number, totalTtcCents: inv.ttc, lines: [{ label: "Pose", nature: "SERVICE" }] });
    const sys = await withOrgContext(app.db, { orgId: O.orgId, role: "SYSTEM" }, (tx) => getFrozenInvoice(tx, inv.id));
    expect(sys?.number).toBe(inv.number);
    expect(await countAs(owner, "einvoice_invoice_data", `invoice_id = '${inv.id}'`)).toBe(1);
  });
});
