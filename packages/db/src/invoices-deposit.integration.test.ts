import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FrozenInvoice } from "@timbak/shared";
import { createCatalogItem, recordStockMovement } from "./catalog.js";
import { putInvoiceSettings } from "./invoice-settings.js";
import { recordPayment } from "./invoice-payments.js";
import { correctInvoice, draftDepositFromQuote, draftFromQuote, getInvoice, issueCreditNote, issueInvoice, listInvoices, saveDepositDraft, saveInvoiceDraft, type IssueDeps } from "./invoices.js";
import { loadAnalyticsFacts } from "./analytics.js";
import { withOrgContext, type OrgContext } from "./org-context.js";
import { acceptQuote, cancelQuote, createClient, createDraft, getQuote, signQuote } from "./quotes.js";
import { invoiceDepositDeductions, invoiceLines, invoiceVatTotals, invoices, stockLevels, stockMovements } from "./schema/index.js";
import { appDb, fakeQuotePdf, ownerDb, seedQuoteReadyOrg, type SeededOrg } from "./test-helpers.js";

/* T2.3 étape 2 (ADR-029) — factures d'acompte et facture de solde, émission. */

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
const fakePdf = async (f: FrozenInvoice) =>
  new TextEncoder().encode(`%PDF-1.7 ${f.kind} ${f.number} ${f.totalTtcCents} ${(f.deductions ?? []).map((d) => d.number).join(",")}`.padEnd(200, "x"));

async function readyOrg(label: string): Promise<SeededOrg> {
  const org = await seedQuoteReadyOrg(owner, label);
  await as(org, (tx) =>
    putInvoiceSettings(tx, { paymentDays: 30, latePenaltyText: "Pénalités de retard : trois fois le taux d'intérêt légal", discountText: "néant", vatNumber: "FR83404833048", vatNumberConfirmed: true, shareCapitalCents: null, registration: null, vatOnDebits: false, approvedCenter: false }),
  );
  return org;
}
async function newArticle(o: SeededOrg, stock: number): Promise<string> {
  const r = await as(o, (tx) => createCatalogItem(tx, { kind: "ARTICLE", label: `Radiateur ${crypto.randomUUID().slice(0, 8)}`, reference: null, unit: "PIECE", unitPriceCents: 18_900, vatCategory: "NORMAL", purchasePriceCents: null }, o.adminId));
  if ("error" in r) throw new Error(r.error);
  if (stock > 0) await as(o, (tx) => recordStockMovement(tx, { itemId: r.id, kind: "RECEPTION", qtyMilli: stock }));
  return r.id;
}
/** Devis accepté : 2 radiateurs à 189 € HT (453,60 € TTC), acompte prévu `depositBp`. */
async function acceptedQuote(o: SeededOrg, opts: { depositBp?: number | null; itemId?: string | null; qtyMilli?: number; unitPriceCents?: number } = {}): Promise<string> {
  const client = await as(o, (tx) => createClient(tx, { name: "M. Hoarau", email: "hoarau@exemple.fr", phone: null, addressLine1: "12 chemin des Barreaux", addressLine2: null, postalCode: "97460", city: "Saint-Paul", kind: "PROFESSIONNEL", siren: "732829320" }, o.adminId));
  return as(o, async (tx) => {
    const d = await createDraft(
      tx,
      { clientId: client.id, site: null, note: null, validityDays: 30, depositBp: opts.depositBp === undefined ? 3000 : opts.depositBp, lines: [{ catalogItemId: opts.itemId ?? null, label: "Radiateur", unit: "PIECE", qtyMilli: opts.qtyMilli ?? 2000, unitPriceCents: opts.unitPriceCents ?? 18_900, vatCategory: "NORMAL" }] },
      o.adminId,
    );
    if ("error" in d) throw new Error(d.error);
    const seen = await getQuote(tx, d.id, TODAY);
    const s = await signQuote(tx, d.id, { now: NOW, buildPdf: fakeQuotePdf, seen: { updatedAt: seen!.updatedAt, totalTtcCents: seen!.totalTtcCents } });
    if ("error" in s) throw new Error(s.error);
    await acceptQuote(tx, d.id);
    return d.id;
  });
}
async function depositDraft(o: SeededOrg, quoteId: string, mode: "DEVIS" | "POURCENTAGE" | "MONTANT" = "DEVIS", value: number | null = null): Promise<string> {
  const r = await as(o, (tx) => draftDepositFromQuote(tx, quoteId, o.adminId, TODAY));
  if ("error" in r) throw new Error(r.error);
  if (mode !== "DEVIS" || value !== null) {
    const s = await as(o, (tx) => saveDepositDraft(tx, r.id, { mode, value, operationDate: TODAY, paymentDays: 30, note: null }));
    if (s !== "OK") throw new Error(s);
  }
  return r.id;
}
async function balanceDraft(o: SeededOrg, quoteId: string): Promise<string> {
  const r = await as(o, (tx) => draftFromQuote(tx, quoteId, o.adminId, TODAY));
  if ("error" in r) throw new Error(r.error);
  return r.id;
}
function issue(o: SeededOrg, id: string, over: Partial<IssueDeps> = {}) {
  return withOrgContext(app.db, asAdmin(o), async (tx) => {
    const seen = await getInvoice(tx, id, TODAY);
    return issueInvoice(tx, id, { now: NOW, userId: o.adminId, seen: { updatedAt: seen?.updatedAt ?? "", totalTtcCents: seen?.totalTtcCents ?? 0 }, buildPdf: fakePdf, ...over });
  });
}
const creditAll = (o: SeededOrg, id: string) => as(o, (tx) => issueCreditNote(tx, id, { mode: "TOUT", backToStock: false, reason: null }, { now: NOW, userId: o.adminId, buildPdf: fakePdf }));
const level = async (itemId: string) => {
  const [l] = await owner.db.select().from(stockLevels).where(eq(stockLevels.itemId, itemId));
  return { physical: Number(l?.physicalMilli ?? 0), reserved: Number(l?.reservedMilli ?? 0) };
};

let A: SeededOrg;
beforeAll(async () => {
  A = await readyOrg("AcompteEmit");
});

describe("facture d'acompte", () => {
  it("acompte prévu au devis : 136,08 € (HT 113,40 €, TVA 22,68 €), numéroté dans la suite F comme les factures", async () => {
    const q = await acceptedQuote(A);
    const id = await depositDraft(A, q);
    const draft = await as(A, (tx) => getInvoice(tx, id, TODAY));
    expect(draft).toMatchObject({ kind: "ACOMPTE", totalHtCents: 11_340, totalVatCents: 2268, totalTtcCents: 13_608, issueBlockers: [] });
    expect(draft!.deposit).toMatchObject({ mode: "DEVIS", quoteDepositBp: 3000, quoteTotalTtcCents: 45_360, alreadyRequestedCents: 0, remainingCents: 45_360 });
    expect(draft!.lines.map((l) => l.label)).toEqual([`Acompte de 30 % sur le devis ${draft!.quote!.number}`]);
    const r = await issue(A, id);
    if ("error" in r) throw new Error(r.error);
    expect(r.number).toMatch(/^F-2026-\d{4}$/);
    const [row] = await owner.db.select().from(invoices).where(eq(invoices.id, id));
    expect(row).toMatchObject({ series: "F", totalTtcCents: 13_608, totalVatCents: 2268 });
    expect(await owner.db.select({ base: invoiceVatTotals.baseCents, vat: invoiceVatTotals.vatCents }).from(invoiceVatTotals).where(eq(invoiceVatTotals.invoiceId, id))).toEqual([{ base: 11_340, vat: 2268 }]);
    expect(await owner.db.select({ price: invoiceLines.unitPriceCents, total: invoiceLines.lineTotalCents }).from(invoiceLines).where(eq(invoiceLines.invoiceId, id))).toEqual([{ price: 11_340, total: 11_340 }]);
    // La facture suivante prend le numéro suivant de la même suite.
    const bal = await balanceDraft(A, q);
    const r2 = await issue(A, bal);
    if ("error" in r2) throw new Error(r2.error);
    expect(Number(r2.number.slice(-4))).toBe(Number(r.number.slice(-4)) + 1);
  });

  it("pourcentage et montant ; plusieurs acomptes dans la limite du devis", async () => {
    const q = await acceptedQuote(A);
    const a = await depositDraft(A, q, "POURCENTAGE", 4000);
    expect((await as(A, (tx) => getInvoice(tx, a, TODAY)))!.totalTtcCents).toBe(18_144);
    expect("number" in (await issue(A, a))).toBe(true);
    const b = await depositDraft(A, q, "MONTANT", 27_216);
    const bd = await as(A, (tx) => getInvoice(tx, b, TODAY));
    expect(bd).toMatchObject({ totalTtcCents: 27_216, issueBlockers: [] });
    expect(bd!.deposit).toMatchObject({ alreadyRequestedCents: 18_144, remainingCents: 27_216 });
    expect(bd!.lines[0]!.label).toMatch(/^Acompte sur le devis D-/);
    expect("number" in (await issue(A, b))).toBe(true);
    // Plus rien à demander.
    expect(await as(A, (tx) => draftDepositFromQuote(tx, q, A.adminId, TODAY))).toEqual({ error: "ACOMPTE_TROP_GRAND" });
  });

  it("montant au-delà du reste ou acompte non prévu : bloqué à l'aperçu et à l'émission", async () => {
    const q = await acceptedQuote(A);
    const id = await depositDraft(A, q, "MONTANT", 45_361);
    expect((await as(A, (tx) => getInvoice(tx, id, TODAY)))!.issueBlockers).toContain("ACOMPTE_TROP_GRAND");
    expect(await issue(A, id)).toEqual({ error: "ACOMPTE_TROP_GRAND" });
    const q2 = await acceptedQuote(A, { depositBp: null });
    const id2 = await depositDraft(A, q2);
    expect((await as(A, (tx) => getInvoice(tx, id2, TODAY)))!.deposit!.mode).toBe("POURCENTAGE");
    expect(await as(A, (tx) => saveDepositDraft(tx, id2, { mode: "DEVIS", value: null, operationDate: TODAY, paymentDays: 30, note: null }))).toBe("OK");
    expect((await as(A, (tx) => getInvoice(tx, id2, TODAY)))!.issueBlockers).toContain("ACOMPTE_NON_PREVU");
  });

  it("ne touche pas au stock", async () => {
    const item = await newArticle(A, 5000);
    const q = await acceptedQuote(A, { itemId: item });
    const before = await level(item);
    expect("number" in (await issue(A, await depositDraft(A, q)))).toBe(true);
    expect(await level(item)).toEqual(before);
    expect(before.reserved).toBe(2000);
  });

  it("deux acomptes émis en même temps qui dépassent le devis : un seul passe", async () => {
    const q = await acceptedQuote(A);
    const a = await depositDraft(A, q, "POURCENTAGE", 6000);
    const b = await depositDraft(A, q, "POURCENTAGE", 6000);
    const res = await Promise.all([issue(A, a), issue(A, b)]);
    expect(res.filter((r) => "number" in r)).toHaveLength(1);
    expect(res.filter((r) => "error" in r)).toEqual([{ error: "ACOMPTE_TROP_GRAND" }]);
  });

  it("après un solde émis : aucun nouvel acompte", async () => {
    const q = await acceptedQuote(A);
    const pending = await depositDraft(A, q);
    expect("number" in (await issue(A, await balanceDraft(A, q)))).toBe(true);
    expect(await as(A, (tx) => draftDepositFromQuote(tx, q, A.adminId, TODAY))).toEqual({ error: "SOLDE_DEJA_EMIS" });
    expect(await issue(A, pending)).toEqual({ error: "SOLDE_DEJA_EMIS" });
  });

  it("devis avec un acompte émis : pas d'annulation du devis", async () => {
    const q = await acceptedQuote(A);
    await issue(A, await depositDraft(A, q));
    expect(await as(A, (tx) => cancelQuote(tx, q))).toBe("FACTURE_EXISTE");
  });

  it("le devis liste ses acomptes", async () => {
    const q = await acceptedQuote(A);
    const a = await depositDraft(A, q);
    await issue(A, a);
    const b = await depositDraft(A, q, "MONTANT", 1000);
    const quote = await as(A, (tx) => getQuote(tx, q, TODAY));
    expect(quote!.deposits.map((d) => [d.id, d.state, d.totalTtcCents])).toEqual([
      [a, "A_PAYER", 13_608],
      [b, "BROUILLON", null],
    ]);
  });
});

describe("facture de solde", () => {
  it("déduit les acomptes émis et non annulés (pas les brouillons), et sort le stock une seule fois", async () => {
    const item = await newArticle(A, 5000);
    const q = await acceptedQuote(A, { itemId: item });
    const kept = await depositDraft(A, q);
    const keptNo = await issue(A, kept);
    const cancelled = await depositDraft(A, q, "MONTANT", 1000);
    await issue(A, cancelled);
    expect("number" in (await creditAll(A, cancelled))).toBe(true);
    await depositDraft(A, q, "MONTANT", 2000); // brouillon : ignoré
    const bal = await balanceDraft(A, q);
    const preview = await as(A, (tx) => getInvoice(tx, bal, TODAY));
    expect(preview).toMatchObject({ totalHtCents: 26_460, totalVatCents: 5292, totalTtcCents: 31_752, issueBlockers: [] });
    expect(preview!.worksTotals).toMatchObject({ totalHtCents: 37_800, totalVatCents: 7560, totalTtcCents: 45_360 });
    expect(preview!.deductions.map((d) => [d.invoiceId, d.totalTtcCents, d.paid])).toEqual([[kept, 13_608, false]]);
    const r = await issue(A, bal);
    if ("error" in r) throw new Error(r.error);
    const ded = await owner.db.select().from(invoiceDepositDeductions).where(eq(invoiceDepositDeductions.invoiceId, bal));
    expect(ded.map((d) => [d.depositInvoiceId, d.depositNumber, d.vatBp, d.baseCents, d.vatCents])).toEqual([[kept, "number" in keptNo ? keptNo.number : "", 2000, 11_340, 2268]]);
    const [row] = await owner.db.select().from(invoices).where(eq(invoices.id, bal));
    expect(row).toMatchObject({ totalHtCents: 26_460, totalVatCents: 5292, totalTtcCents: 31_752 });
    expect(await level(item)).toEqual({ physical: 3000, reserved: 0 });
    const issued = await as(A, (tx) => getInvoice(tx, bal, TODAY));
    expect(issued!.deductions.map((d) => d.number)).toEqual(["number" in keptNo ? keptNo.number : ""]);
    expect(issued!.worksTotals!.totalTtcCents).toBe(45_360);
    // Analyse d'activité (T2.6) : le solde est reconnu, l'avoir d'acompte connaît la pièce qu'il annule.
    const facts = await as(A, (tx) => loadAnalyticsFacts(tx, "2000-01-01", "2100-12-31"));
    expect(facts.docs.find((d) => d.id === bal)?.isBalance).toBe(true);
    expect(facts.docs.find((d) => d.id === kept)?.isBalance).toBe(false);
    expect(facts.docs.filter((d) => d.kind === "AVOIR").every((d) => d.creditedKind === "ACOMPTE")).toBe(true);
    expect(facts.docs.some((d) => d.kind === "AVOIR")).toBe(true);
  });

  it("travaux réduits sous les acomptes : bloqué, rien de numéroté", async () => {
    const q = await acceptedQuote(A);
    await issue(A, await depositDraft(A, q, "POURCENTAGE", 10_000));
    const bal = await balanceDraft(A, q);
    const d = await as(A, (tx) => getInvoice(tx, bal, TODAY));
    await as(A, (tx) =>
      saveInvoiceDraft(tx, bal, {
        clientId: d!.client!.id,
        site: null,
        operationDate: TODAY,
        purchaseOrder: null,
        paymentDays: 30,
        note: null,
        lines: d!.lines.map((l) => ({ catalogItemId: l.catalogItemId, label: l.label, unit: l.unit, qtyMilli: 1000, unitPriceCents: l.unitPriceCents, vatCategory: l.vatCategory, nature: l.nature })),
      }),
    );
    expect((await as(A, (tx) => getInvoice(tx, bal, TODAY)))!.issueBlockers).toContain("ACOMPTES_SUPERIEURS");
    const before = await owner.db.select({ n: invoices.number }).from(invoices).where(and(eq(invoices.organizationId, A.orgId), eq(invoices.series, "F")));
    expect(await issue(A, bal)).toEqual({ error: "ACOMPTES_SUPERIEURS" });
    const after = await owner.db.select({ n: invoices.number }).from(invoices).where(and(eq(invoices.organizationId, A.orgId), eq(invoices.series, "F")));
    expect(after.length).toBe(before.length);
  });

  it("acompte facturé à un taux que le solde n'a plus : bloqué sur ce taux", async () => {
    const q = await acceptedQuote(A);
    await issue(A, await depositDraft(A, q));
    const bal = await balanceDraft(A, q);
    const d = await as(A, (tx) => getInvoice(tx, bal, TODAY));
    await as(A, (tx) =>
      saveInvoiceDraft(tx, bal, {
        clientId: d!.client!.id,
        site: null,
        operationDate: TODAY,
        purchaseOrder: null,
        paymentDays: 30,
        note: null,
        lines: d!.lines.map((l) => ({ catalogItemId: l.catalogItemId, label: l.label, unit: l.unit, qtyMilli: l.qtyMilli, unitPriceCents: l.unitPriceCents, vatCategory: "INTERMEDIAIRE" as const, nature: l.nature })),
      }),
    );
    expect(await issue(A, bal)).toEqual({ error: "ACOMPTES_SUPERIEURS" });
  });

  it("sans acompte : facture complète comme à l'étape 1", async () => {
    const q = await acceptedQuote(A);
    const bal = await balanceDraft(A, q);
    const p = await as(A, (tx) => getInvoice(tx, bal, TODAY));
    expect(p).toMatchObject({ totalTtcCents: 45_360, deductions: [], worksTotals: null });
    expect("number" in (await issue(A, bal))).toBe(true);
    expect(await owner.db.select().from(invoiceDepositDeductions).where(eq(invoiceDepositDeductions.invoiceId, bal))).toEqual([]);
  });
});

describe("stock : la réservation du devis tombe à zéro au solde", () => {
  it("mouvements du solde seulement", async () => {
    const item = await newArticle(A, 5000);
    const q = await acceptedQuote(A, { itemId: item });
    await issue(A, await depositDraft(A, q));
    await issue(A, await balanceDraft(A, q));
    const moves = await owner.db.select({ kind: stockMovements.kind }).from(stockMovements).where(eq(stockMovements.itemId, item));
    expect(moves.map((m) => m.kind).sort()).toEqual(["RECEPTION", "RESERVATION", "SORTIE_RESERVEE"].sort());
  });
});

/* Tâche 4 : avoirs et correction sur acompte et solde (dont les 2 cas limites demandés par Nicolas le 14/12). */

const frozenSeen: FrozenInvoice[] = [];
const capturePdf = async (f: FrozenInvoice) => {
  frozenSeen.push(f);
  return fakePdf(f);
};
const credit = (o: SeededOrg, id: string, req: Parameters<typeof issueCreditNote>[2]) => as(o, (tx) => issueCreditNote(tx, id, req, { now: NOW, userId: o.adminId, buildPdf: capturePdf }));
const totalsOf = async (id: string) => {
  const [r] = await owner.db.select({ ht: invoices.totalHtCents, vat: invoices.totalVatCents, ttc: invoices.totalTtcCents }).from(invoices).where(eq(invoices.id, id));
  return r!;
};
async function issuedId(o: SeededOrg, id: string): Promise<string> {
  const r = await issue(o, id);
  if ("error" in r) throw new Error(r.error);
  return id;
}

describe("avoir sur une facture de solde (cas limite 1)", () => {
  it("avoir partiel puis avoir du reste : la somme des avoirs est exactement le net du solde", async () => {
    const q = await acceptedQuote(A);
    await issuedId(A, await depositDraft(A, q)); // 136,08 €
    const bal = await issuedId(A, await balanceDraft(A, q)); // net 317,52 € (HT 264,60, TVA 52,92)
    const line = (await as(A, (tx) => getInvoice(tx, bal, TODAY)))!.lines[0]!;
    const a1 = await credit(A, bal, { mode: "LIGNES", lines: [{ lineId: line.id, qtyMilli: 1000, backToStock: false }], reason: null });
    if ("error" in a1) throw new Error(a1.error);
    expect(await totalsOf(a1.id)).toEqual({ ht: 18_900, vat: 3780, ttc: 22_680 });
    const a2 = await credit(A, bal, { mode: "TOUT", backToStock: false, reason: null });
    if ("error" in a2) throw new Error(a2.error);
    expect(await totalsOf(a2.id)).toEqual({ ht: 7560, vat: 1512, ttc: 9072 });
    const rates = await owner.db.select({ base: invoiceVatTotals.baseCents, vat: invoiceVatTotals.vatCents }).from(invoiceVatTotals).where(eq(invoiceVatTotals.invoiceId, a2.id));
    expect(rates).toEqual([{ base: 7560, vat: 1512 }]);
    // PDF de l'avoir du reste : montants nets, la part réglée par l'acompte est rappelée à part.
    const f = frozenSeen.at(-1)!;
    expect(f).toMatchObject({ kind: "AVOIR", totalTtcCents: 9072, credited: { number: expect.stringMatching(/^F-/) } });
    expect(f.coveredByDeposits).toEqual({ totalHtCents: 11_340, totalVatCents: 2268, totalTtcCents: 13_608 });
    expect((await as(A, (tx) => getInvoice(tx, bal, TODAY)))!.state).toBe("ANNULEE_PAR_AVOIR");
  });

  it("acompte de 90 % : un avoir partiel d'une ligne est plafonné au net du solde", async () => {
    const q = await acceptedQuote(A);
    await issuedId(A, await depositDraft(A, q, "POURCENTAGE", 9000)); // 408,24 €
    const bal = await issuedId(A, await balanceDraft(A, q)); // net 45,36 €
    expect(await totalsOf(bal)).toEqual({ ht: 3780, vat: 756, ttc: 4536 });
    const line = (await as(A, (tx) => getInvoice(tx, bal, TODAY)))!.lines[0]!;
    const a = await credit(A, bal, { mode: "LIGNES", lines: [{ lineId: line.id, qtyMilli: 1000, backToStock: false }], reason: null });
    if ("error" in a) throw new Error(a.error);
    expect(await totalsOf(a.id)).toEqual({ ht: 3780, vat: 756, ttc: 4536 });
    expect(frozenSeen.at(-1)!.coveredByDeposits).toEqual({ totalHtCents: 15_120, totalVatCents: 3024, totalTtcCents: 18_144 });
    // Plus rien de crédité au-delà : l'avoir de la dernière ligne est à 0 €.
    const b = await credit(A, bal, { mode: "TOUT", backToStock: false, reason: null });
    if ("error" in b) throw new Error(b.error);
    expect((await totalsOf(b.id)).ttc).toBe(0);
  });

  it("facture sans acompte : rien de « réglé par les acomptes » sur l'avoir", async () => {
    const q = await acceptedQuote(A);
    const bal = await issuedId(A, await balanceDraft(A, q));
    expect("number" in (await credit(A, bal, { mode: "TOUT", backToStock: false, reason: null }))).toBe(true);
    expect(frozenSeen.at(-1)!.coveredByDeposits).toBeUndefined();
  });
});

describe("avoir sur une facture d'acompte (cas limite 2)", () => {
  it("avoir total accepté ; avoir partiel refusé", async () => {
    const q = await acceptedQuote(A);
    const dep = await issuedId(A, await depositDraft(A, q));
    const line = (await as(A, (tx) => getInvoice(tx, dep, TODAY)))!.lines[0]!;
    expect(await credit(A, dep, { mode: "LIGNES", lines: [{ lineId: line.id, qtyMilli: 1000, backToStock: false }], reason: null })).toEqual({ error: "AVOIR_TOTAL_SEULEMENT" });
    const a = await credit(A, dep, { mode: "TOUT", backToStock: false, reason: null });
    if ("error" in a) throw new Error(a.error);
    expect(await totalsOf(a.id)).toEqual({ ht: 11_340, vat: 2268, ttc: 13_608 });
  });

  it("ACOMPTE_DEJA_DEDUIT tant que le solde qui le déduit vit ; accepté une fois le solde entièrement annulé", async () => {
    const q = await acceptedQuote(A);
    const dep = await issuedId(A, await depositDraft(A, q));
    const bal = await issuedId(A, await balanceDraft(A, q));
    expect(await creditAll(A, dep)).toEqual({ error: "ACOMPTE_DEJA_DEDUIT" });
    // Solde partiellement annulé : il vit encore.
    const line = (await as(A, (tx) => getInvoice(tx, bal, TODAY)))!.lines[0]!;
    expect("number" in (await credit(A, bal, { mode: "LIGNES", lines: [{ lineId: line.id, qtyMilli: 1000, backToStock: false }], reason: null }))).toBe(true);
    expect(await creditAll(A, dep)).toEqual({ error: "ACOMPTE_DEJA_DEDUIT" });
    expect(await as(A, (tx) => correctInvoice(tx, dep, { now: NOW, userId: A.adminId, buildPdf: fakePdf }))).toEqual({ error: "ACOMPTE_DEJA_DEDUIT" });
    // Solde entièrement annulé : l'acompte peut être annulé.
    expect("number" in (await creditAll(A, bal))).toBe(true);
    expect("number" in (await creditAll(A, dep))).toBe(true);
  });
});

describe("corriger un acompte ou un solde", () => {
  it("corriger un acompte payé : avoir + brouillon d'acompte du même montant, paiement reporté à son émission", async () => {
    const q = await acceptedQuote(A);
    const dep = await issuedId(A, await depositDraft(A, q));
    expect(await as(A, (tx) => recordPayment(tx, dep, { paidOn: TODAY, method: "VIREMENT", amountCents: 5000 }, A.adminId))).toHaveProperty("id");
    const c = await as(A, (tx) => correctInvoice(tx, dep, { now: NOW, userId: A.adminId, buildPdf: fakePdf }));
    if ("error" in c) throw new Error(c.error);
    const copy = await as(A, (tx) => getInvoice(tx, c.draftId, TODAY));
    expect(copy).toMatchObject({ kind: "ACOMPTE", status: "BROUILLON", totalTtcCents: 13_608, correctsInvoice: { id: dep }, issueBlockers: [] });
    expect(copy!.deposit).toMatchObject({ mode: "DEVIS", alreadyRequestedCents: 0 });
    await issuedId(A, c.draftId);
    const old = await as(A, (tx) => getInvoice(tx, dep, TODAY));
    const neu = await as(A, (tx) => getInvoice(tx, c.draftId, TODAY));
    expect(old).toMatchObject({ state: "ANNULEE_PAR_AVOIR", paidCents: 0 });
    expect(neu).toMatchObject({ state: "A_PAYER", paidCents: 5000, balanceCents: 8608 });
  });

  it("corriger un solde : avoir du reste + copie qui redéduit les mêmes acomptes", async () => {
    const q = await acceptedQuote(A);
    const dep = await issuedId(A, await depositDraft(A, q));
    const bal = await issuedId(A, await balanceDraft(A, q));
    const c = await as(A, (tx) => correctInvoice(tx, bal, { now: NOW, userId: A.adminId, buildPdf: fakePdf }));
    if ("error" in c) throw new Error(c.error);
    const copy = await as(A, (tx) => getInvoice(tx, c.draftId, TODAY));
    expect(copy).toMatchObject({ kind: "FACTURE", totalTtcCents: 31_752, issueBlockers: [] });
    expect(copy!.deductions.map((d) => d.invoiceId)).toEqual([dep]);
    await issuedId(A, c.draftId);
    const ded = await owner.db.select({ d: invoiceDepositDeductions.depositInvoiceId }).from(invoiceDepositDeductions).where(eq(invoiceDepositDeductions.invoiceId, c.draftId));
    expect(ded).toEqual([{ d: dep }]);
    expect(await totalsOf(c.draftId)).toEqual({ ht: 26_460, vat: 5292, ttc: 31_752 });
    // L'acompte est à nouveau déduit par un solde vivant.
    expect(await creditAll(A, dep)).toEqual({ error: "ACOMPTE_DEJA_DEDUIT" });
  });
});

/* Revue indépendante (C1) : un acompte annulé pendant l'émission du solde ne doit jamais rester déduit. */
describe("acompte annulé pendant l'émission du solde", () => {
  it("le solde attend l'avoir de l'acompte, puis ne le déduit pas", async () => {
    const q = await acceptedQuote(A);
    const dep = await issuedId(A, await depositDraft(A, q));
    const bal = await balanceDraft(A, q);
    let started!: () => void;
    const inPdf = new Promise<void>((r) => (started = r));
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const slowPdf = async (f: FrozenInvoice) => {
      started();
      await held;
      return fakePdf(f);
    };
    const creditP = as(A, (tx) => issueCreditNote(tx, dep, { mode: "TOUT", backToStock: false, reason: null }, { now: NOW, userId: A.adminId, buildPdf: slowPdf }));
    await inPdf; // l'avoir tient le verrou de l'acompte
    const balanceP = issue(A, bal);
    await new Promise((r) => setTimeout(r, 300));
    release();
    const [c, b] = await Promise.all([creditP, balanceP]);
    expect("number" in c).toBe(true);
    // Le solde vu à l'aperçu (317,52 €) ne vaut plus : rien n'est émis, l'acompte n'est déduit nulle part.
    expect(b).toEqual({ error: "FACTURE_CHANGEE" });
    expect(await owner.db.select().from(invoiceDepositDeductions).where(eq(invoiceDepositDeductions.depositInvoiceId, dep))).toEqual([]);
    const again = await issue(A, bal);
    if ("error" in again) throw new Error(again.error);
    expect((await totalsOf(bal)).ttc).toBe(45_360);
  });
});

describe("acomptes qui couvrent tout le devis", () => {
  it("30 % puis le reste sur 100,03 € HT : le solde passe à 0 €, sans refus d'arrondi", async () => {
    const q = await acceptedQuote(A, { qtyMilli: 1000, unitPriceCents: 10_003 });
    const first = await depositDraft(A, q);
    expect("number" in (await issue(A, first))).toBe(true);
    const quote = await as(A, (tx) => getQuote(tx, q, TODAY));
    const rest = quote!.totalTtcCents - 3601;
    const second = await depositDraft(A, q, "MONTANT", rest);
    const r2 = await issue(A, second);
    if ("error" in r2) throw new Error(r2.error);
    const bal = await balanceDraft(A, q);
    const preview = await as(A, (tx) => getInvoice(tx, bal, TODAY));
    expect(preview).toMatchObject({ totalHtCents: 0, totalVatCents: 0, totalTtcCents: 0, issueBlockers: [] });
    const r = await issue(A, bal);
    if ("error" in r) throw new Error(r.error);
    const ded = await owner.db.select().from(invoiceDepositDeductions).where(eq(invoiceDepositDeductions.invoiceId, bal));
    expect(ded.reduce((s, d) => s + d.baseCents, 0)).toBe(10_003);
    expect(ded.reduce((s, d) => s + d.vatCents, 0)).toBe(2001);
    // Solde à 0 € : réglé, pas « annulé par avoir » ; annulé seulement quand un avoir crédite toutes ses lignes.
    expect((await as(A, (tx) => getInvoice(tx, bal, TODAY)))!.state).toBe("PAYEE");
    expect((await as(A, (tx) => listInvoices(tx, TODAY))).find((i) => i.id === bal)!.state).toBe("PAYEE");
    expect("number" in (await creditAll(A, bal))).toBe(true);
    expect((await as(A, (tx) => getInvoice(tx, bal, TODAY)))!.state).toBe("ANNULEE_PAR_AVOIR");
    expect((await as(A, (tx) => listInvoices(tx, TODAY))).find((i) => i.id === bal)!.state).toBe("ANNULEE_PAR_AVOIR");
  });
  it("avoir partiel plafonné au net du solde : le solde n'est pas affiché « annulé »", async () => {
    const q = await acceptedQuote(A);
    await issuedId(A, await depositDraft(A, q, "POURCENTAGE", 9000));
    const bal = await issuedId(A, await balanceDraft(A, q));
    const line = (await as(A, (tx) => getInvoice(tx, bal, TODAY)))!.lines[0]!;
    const c = await credit(A, bal, { mode: "LIGNES", lines: [{ lineId: line.id, qtyMilli: 1000, backToStock: false }], reason: null });
    expect("number" in c).toBe(true);
    expect((await as(A, (tx) => getInvoice(tx, bal, TODAY)))!.state).toBe("PAYEE");
    expect((await as(A, (tx) => listInvoices(tx, TODAY))).find((i) => i.id === bal)!.state).toBe("PAYEE");
  });
});
