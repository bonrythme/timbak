import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FrozenInvoice, InvoiceDraftInput } from "@timbak/shared";
import { createCatalogItem, recordStockMovement } from "./catalog.js";
import { cancelPayment, recordPayment } from "./invoice-payments.js";
import { putInvoiceSettings } from "./invoice-settings.js";
import { correctInvoice, createInvoiceDraft, draftFromQuote, getInvoice, issueCreditNote, issueInvoice } from "./invoices.js";
import { withOrgContext, type OrgContext } from "./org-context.js";
import { acceptQuote, cancelQuote, createClient, createDraft, getQuote, signQuote } from "./quotes.js";
import { auditLogs, invoicePayments, stockLevels, stockMovements } from "./schema/index.js";
import { appDb, fakeQuotePdf, ownerDb, seedQuoteReadyOrg, type SeededOrg } from "./test-helpers.js";

const owner = ownerDb();
const app = appDb();
let O: SeededOrg;
const asAdmin = (o: SeededOrg): OrgContext => ({ orgId: o.orgId, userId: o.adminId, role: "ADMIN" });
const as = <T>(fn: Parameters<typeof withOrgContext<T>>[2]) => withOrgContext<T>(app.db, asAdmin(O), fn);
const NOW = new Date("2026-12-13T10:00:00Z");
const TODAY = "2026-12-13";
const fakePdf = async (f: FrozenInvoice) => new TextEncoder().encode(`%PDF-1.7 ${f.number} ${f.totalTtcCents} ${f.credited?.number ?? ""}`.padEnd(200, "x"));
const deps = () => ({ now: NOW, userId: O.adminId, buildPdf: fakePdf });

beforeAll(async () => {
  O = await seedQuoteReadyOrg(owner, "Credit");
  await withOrgContext(app.db, { orgId: O.orgId, userId: O.adminId, role: "ADMIN" }, (tx) =>
    putInvoiceSettings(tx, { paymentDays: 30, latePenaltyText: "Pénalités de retard : trois fois le taux d'intérêt légal", discountText: "néant", vatNumber: "FR83404833048", vatNumberConfirmed: true, shareCapitalCents: null, registration: null, vatOnDebits: false, approvedCenter: false }),
  );
});
afterAll(async () => {
  await app.close();
  await owner.close();
});

let clientId: string;
async function client(): Promise<string> {
  clientId ??= (await as((tx) => createClient(tx, { name: "M. Hoarau", email: null, phone: null, addressLine1: "12 chemin", addressLine2: null, postalCode: "97460", city: "Saint-Paul", kind: "PARTICULIER", siren: null }, O.adminId))).id;
  return clientId;
}
async function article(stock: number): Promise<string> {
  const r = await as((tx) => createCatalogItem(tx, { kind: "ARTICLE", label: `Article ${crypto.randomUUID().slice(0, 8)}`, reference: null, unit: "PIECE", unitPriceCents: 300, vatCategory: "NORMAL", purchasePriceCents: null }, O.adminId));
  if ("error" in r) throw new Error(r.error);
  if (stock) await as((tx) => recordStockMovement(tx, { itemId: r.id, kind: "RECEPTION", qtyMilli: stock }));
  return r.id;
}
const line = (o: Partial<InvoiceDraftInput["lines"][number]> = {}): InvoiceDraftInput["lines"][number] => ({ catalogItemId: null, label: "Pose", unit: "HEURE", qtyMilli: 1_000, unitPriceCents: 4_500, vatCategory: "NORMAL", nature: "SERVICE", ...o });
async function issueNew(id: string): Promise<string> {
  const r = await as(async (tx) => {
    const seen = await getInvoice(tx, id, TODAY);
    return issueInvoice(tx, id, { ...deps(), seen: { updatedAt: seen!.updatedAt, totalTtcCents: seen!.totalTtcCents } });
  });
  if ("error" in r) throw new Error(r.error);
  return r.number;
}
async function issued(lines: InvoiceDraftInput["lines"]): Promise<string> {
  const c = await client();
  const d = await as((tx) => createInvoiceDraft(tx, { clientId: c, site: null, operationDate: TODAY, purchaseOrder: null, paymentDays: 30, note: null, lines }, O.adminId));
  if ("error" in d) throw new Error(d.error);
  await issueNew(d.id);
  return d.id;
}
const physical = async (itemId: string) => Number((await owner.db.select().from(stockLevels).where(eq(stockLevels.itemId, itemId)))[0]?.physicalMilli ?? 0);
const read = (id: string) => as((tx) => getInvoice(tx, id, TODAY));

describe("avoirs", () => {
  it("avoir partiel de 2 lignes : quantités restantes justes, totaux, numéro A-, journal", async () => {
    const id = await issued([line({ qtyMilli: 3_000 }), line({ label: "Déplacement", qtyMilli: 2_000, unitPriceCents: 3_000 })]);
    const inv = await read(id);
    const [l1, l2] = inv!.lines;
    const r = await as((tx) => issueCreditNote(tx, id, { mode: "LIGNES", lines: [{ lineId: l1!.id, qtyMilli: 1_000, backToStock: false }, { lineId: l2!.id, qtyMilli: 2_000, backToStock: false }], reason: "Erreur de quantité" }, deps()));
    if ("error" in r) throw new Error(r.error);
    expect(r.number).toMatch(/^A-2026-\d{4}$/);
    const after = await read(id);
    expect(after!.lines.map((l) => l.creditableQtyMilli)).toEqual([2_000, 0]);
    const avoir = await read(r.id);
    expect(avoir).toMatchObject({ kind: "AVOIR", status: "EMISE", note: "Erreur de quantité", totalHtCents: 10_500, totalVatCents: 2_100, totalTtcCents: 12_600, creditedInvoice: { id } });
    expect(after!.creditedTtcCents).toBe(12_600);
    expect(after!.creditNotes.map((c) => c.number)).toEqual([r.number]);
    const [log] = await owner.db.select().from(auditLogs).where(and(eq(auditLogs.entityId, r.id), eq(auditLogs.action, "CREDIT_NOTE_ISSUED")));
    expect(log!.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(await as((tx) => issueCreditNote(tx, id, { mode: "LIGNES", lines: [{ lineId: l1!.id, qtyMilli: 2_001, backToStock: false }] }, deps()))).toEqual({ error: "QUANTITE_TROP_GRANDE" });
  });

  it("jamais plus que facturé : 5 avoirs d'une ligne à 3,00 € ramènent la TVA totale à 1,28 € (TVA 8,50 %)", async () => {
    const o = await seedQuoteReadyOrg(owner, "CreditRun");
    const { organizationTaxSettings } = await import("./schema/index.js");
    await owner.db.insert(organizationTaxSettings).values({ organizationId: o.orgId, territory: "REUNION", isMicro: false, microActivity: null, cfpCategory: null, vlOption: null, activityStart: null, chargesVat: "YES", confirmedRates: [], confirmedBy: o.adminId, confirmedAt: new Date(Date.now() + 1000) });
    const run = <T>(fn: Parameters<typeof withOrgContext<T>>[2]) => withOrgContext<T>(app.db, asAdmin(o), fn);
    await run((tx) => putInvoiceSettings(tx, { paymentDays: 30, latePenaltyText: "x", discountText: "néant", vatNumber: "FR83404833048", vatNumberConfirmed: true, shareCapitalCents: null, registration: null, vatOnDebits: false, approvedCenter: false }));
    const c = await run((tx) => createClient(tx, { name: "Y", email: null, phone: null, addressLine1: "1 rue", addressLine2: null, postalCode: "97400", city: "Saint-Denis", kind: "PARTICULIER", siren: null }, o.adminId));
    const lines = Array.from({ length: 5 }, (_, i) => line({ label: `L${i}`, qtyMilli: 1_000, unitPriceCents: 300 }));
    const id = await run(async (tx) => {
      const d = await createInvoiceDraft(tx, { clientId: c.id, site: null, operationDate: TODAY, purchaseOrder: null, paymentDays: 30, note: null, lines }, o.adminId);
      if ("error" in d) throw new Error(d.error);
      const seen = await getInvoice(tx, d.id, TODAY);
      const r = await issueInvoice(tx, d.id, { now: NOW, userId: o.adminId, buildPdf: fakePdf, seen: { updatedAt: seen!.updatedAt, totalTtcCents: seen!.totalTtcCents } });
      if ("error" in r) throw new Error(r.error);
      return d.id;
    });
    const inv = await run((tx) => getInvoice(tx, id, TODAY));
    expect(inv!.totalVatCents).toBe(128);
    const vats: number[] = [];
    for (const l of inv!.lines) {
      const r = await run((tx) => issueCreditNote(tx, id, { mode: "LIGNES", lines: [{ lineId: l.id, qtyMilli: 1_000, backToStock: false }] }, { now: NOW, userId: o.adminId, buildPdf: fakePdf }));
      if ("error" in r) throw new Error(r.error);
      vats.push((await run((tx) => getInvoice(tx, r.id, TODAY)))!.totalVatCents);
    }
    expect(vats).toEqual([26, 26, 26, 26, 24]);
    expect((await run((tx) => getInvoice(tx, id, TODAY)))!.state).toBe("ANNULEE_PAR_AVOIR");
  });

  it("avoir sur un avoir ou sur un brouillon → PAS_UNE_FACTURE_EMISE ; plus rien à créditer → RIEN_A_CREDITER", async () => {
    const id = await issued([line()]);
    const r = await as((tx) => issueCreditNote(tx, id, { mode: "TOUT" }, deps()));
    if ("error" in r) throw new Error(r.error);
    expect(await as((tx) => issueCreditNote(tx, r.id, { mode: "TOUT" }, deps()))).toEqual({ error: "PAS_UNE_FACTURE_EMISE" });
    expect(await as((tx) => issueCreditNote(tx, id, { mode: "TOUT" }, deps()))).toEqual({ error: "RIEN_A_CREDITER" });
    const d = await as((tx) => createInvoiceDraft(tx, { clientId: null, site: null, operationDate: null, purchaseOrder: null, paymentDays: 30, note: null, lines: [] }, O.adminId));
    if ("error" in d) throw new Error(d.error);
    expect(await as((tx) => issueCreditNote(tx, d.id, { mode: "TOUT" }, deps()))).toEqual({ error: "PAS_UNE_FACTURE_EMISE" });
  });

  it("deux avoirs simultanés de tout le reste : un seul passe", async () => {
    const id = await issued([line({ qtyMilli: 2_000 })]);
    const rs = await Promise.all([as((tx) => issueCreditNote(tx, id, { mode: "TOUT" }, deps())), as((tx) => issueCreditNote(tx, id, { mode: "TOUT" }, deps()))]);
    expect(rs.filter((r) => "number" in r)).toHaveLength(1);
    expect(rs.filter((r) => "error" in r)).toEqual([{ error: "RIEN_A_CREDITER" }]);
  });

  it("retour en stock : coché → l'article revient (Retour client), décoché → rien", async () => {
    const a = await article(10_000);
    const id = await issued([line({ catalogItemId: a, label: "Article", unit: "PIECE", qtyMilli: 4_000, unitPriceCents: 300, nature: "BIEN" })]);
    expect(await physical(a)).toBe(6_000);
    const l = (await read(id))!.lines[0]!;
    expect(l.stocked).toBe(true);
    await as((tx) => issueCreditNote(tx, id, { mode: "LIGNES", lines: [{ lineId: l.id, qtyMilli: 1_000, backToStock: false }] }, deps()));
    expect(await physical(a)).toBe(6_000);
    const r = await as((tx) => issueCreditNote(tx, id, { mode: "LIGNES", lines: [{ lineId: l.id, qtyMilli: 2_000, backToStock: true }] }, deps()));
    if ("error" in r) throw new Error(r.error);
    expect(await physical(a)).toBe(8_000);
    const [m] = await owner.db.select().from(stockMovements).where(and(eq(stockMovements.itemId, a), eq(stockMovements.kind, "RETOUR_CLIENT")));
    expect(m).toMatchObject({ sourceKind: "FACTURE", sourceId: r.id, physicalDeltaMilli: 2_000 });
  });
});

describe("corriger une facture", () => {
  it("après un avoir partiel avec retour : stock final = une seule facture des quantités restantes", async () => {
    const a = await article(10_000);
    const id = await issued([line({ catalogItemId: a, label: "Article", unit: "PIECE", qtyMilli: 5_000, unitPriceCents: 300, nature: "BIEN" }), line()]);
    expect(await physical(a)).toBe(5_000);
    const l = (await read(id))!.lines[0]!;
    await as((tx) => issueCreditNote(tx, id, { mode: "LIGNES", lines: [{ lineId: l.id, qtyMilli: 2_000, backToStock: true }] }, deps()));
    expect(await physical(a)).toBe(7_000);
    const c = await as((tx) => correctInvoice(tx, id, deps()));
    if ("error" in c) throw new Error(c.error);
    expect(c.creditNoteNumber).toMatch(/^A-/);
    expect(await physical(a)).toBe(10_000);
    const copy = await read(c.draftId);
    expect(copy).toMatchObject({ status: "BROUILLON", correctsInvoice: { id } });
    expect(copy!.lines.map((x) => [x.label, x.qtyMilli])).toEqual([
      ["Article", 3_000],
      ["Pose", 1_000],
    ]);
    expect((await read(id))!.state).toBe("ANNULEE_PAR_AVOIR");
    await issueNew(c.draftId);
    expect(await physical(a)).toBe(7_000);
  });

  it("facture payée 100 € puis corrigée, copie émise : ancienne annulée (reste 0), nouvelle payée de 100 €", async () => {
    const id = await issued([line({ unitPriceCents: 10_000, vatCategory: "NORMAL" })]);
    const old = await read(id);
    const p = await as((tx) => recordPayment(tx, id, { paidOn: TODAY, method: "VIREMENT", amountCents: 10_000 }, O.adminId));
    if ("error" in p) throw new Error(p.error);
    const c = await as((tx) => correctInvoice(tx, id, deps()));
    if ("error" in c) throw new Error(c.error);
    // Entre l'avoir et l'émission de la copie, l'ancienne est à rembourser (le client a payé, la facture est annulée).
    expect((await read(id))!.state).toBe("A_REMBOURSER");
    const newNumber = await issueNew(c.draftId);
    const before = await read(id);
    expect(before).toMatchObject({ state: "ANNULEE_PAR_AVOIR", balanceCents: 0, paidCents: 0 });
    const copy = await read(c.draftId);
    expect(copy).toMatchObject({ paidCents: 10_000, balanceCents: old!.totalTtcCents - 10_000 });
    expect(copy!.payments[0]).toMatchObject({ method: "VIREMENT", paidOn: TODAY, note: `Reporté de ${old!.number}` });
    expect(before!.payments[0]!.cancelled).toBe(true);
    expect(newNumber).toMatch(/^F-/);
  });

  it("avoir total seul sur une facture payée : à rembourser au client", async () => {
    const id = await issued([line()]);
    const inv = await read(id);
    await as((tx) => recordPayment(tx, id, { paidOn: TODAY, method: "CHEQUE", amountCents: inv!.totalTtcCents }, O.adminId));
    expect((await read(id))!.state).toBe("PAYEE");
    await as((tx) => issueCreditNote(tx, id, { mode: "TOUT" }, deps()));
    expect(await read(id)).toMatchObject({ state: "A_REMBOURSER", balanceCents: -inv!.totalTtcCents });
  });

  it("après un avoir total, le devis redevient facturable et son annulation ne libère rien", async () => {
    const a = await article(10_000);
    const c = await client();
    const quoteId = await as(async (tx) => {
      const d = await createDraft(tx, { clientId: c, site: null, note: null, validityDays: 30, depositBp: null, lines: [{ catalogItemId: a, label: "Article", unit: "PIECE", qtyMilli: 2_000, unitPriceCents: 300, vatCategory: "NORMAL" }] }, O.adminId);
      if ("error" in d) throw new Error(d.error);
      const seen = await getQuote(tx, d.id, TODAY);
      const s = await signQuote(tx, d.id, { now: NOW, buildPdf: fakeQuotePdf, seen: { updatedAt: seen!.updatedAt, totalTtcCents: seen!.totalTtcCents } });
      if ("error" in s) throw new Error(s.error);
      await acceptQuote(tx, d.id);
      return d.id;
    });
    const d = await as((tx) => draftFromQuote(tx, quoteId, O.adminId, TODAY));
    if ("error" in d) throw new Error(d.error);
    await issueNew(d.id);
    await as((tx) => issueCreditNote(tx, d.id, { mode: "TOUT", backToStock: true }, deps()));
    expect(await physical(a)).toBe(10_000);
    const again = await as((tx) => draftFromQuote(tx, quoteId, O.adminId, TODAY));
    expect("id" in again).toBe(true);
    if ("id" in again) await as((tx) => tx.execute(`delete from invoices where id = '${again.id}'`));
    const before = await owner.db.select().from(stockLevels).where(eq(stockLevels.itemId, a));
    expect(await as((tx) => cancelQuote(tx, quoteId))).toBe("OK");
    const after = await owner.db.select().from(stockLevels).where(eq(stockLevels.itemId, a));
    expect(after).toEqual(before);
  });
});

describe("paiements", () => {
  it("noter, annuler ; annuler deux fois → PAIEMENT_DEJA_ANNULE ; sur un brouillon → PAS_UNE_FACTURE_EMISE", async () => {
    const id = await issued([line()]);
    const p = await as((tx) => recordPayment(tx, id, { paidOn: TODAY, method: "ESPECES", amountCents: 1_000 }, O.adminId));
    if ("error" in p) throw new Error(p.error);
    expect((await read(id))!.paidCents).toBe(1_000);
    expect(await as((tx) => cancelPayment(tx, id, p.id, O.adminId))).toBe("OK");
    expect(await as((tx) => cancelPayment(tx, id, p.id, O.adminId))).toBe("PAIEMENT_DEJA_ANNULE");
    expect(await as((tx) => cancelPayment(tx, id, crypto.randomUUID(), O.adminId))).toBe("PAIEMENT_INTROUVABLE");
    expect((await read(id))!.paidCents).toBe(0);
    const logs = await owner.db.select({ a: auditLogs.action }).from(auditLogs).where(and(eq(auditLogs.entityType, "INVOICE_PAYMENT"), eq(auditLogs.entityId, p.id)));
    expect(logs.map((l) => l.a).sort()).toEqual(["INVOICE_PAYMENT_CANCELLED", "INVOICE_PAYMENT_RECORDED"]);
    const d = await as((tx) => createInvoiceDraft(tx, { clientId: null, site: null, operationDate: null, purchaseOrder: null, paymentDays: 30, note: null, lines: [] }, O.adminId));
    if ("error" in d) throw new Error(d.error);
    expect(await as((tx) => recordPayment(tx, d.id, { paidOn: TODAY, method: "ESPECES", amountCents: 1_000 }, O.adminId))).toEqual({ error: "PAS_UNE_FACTURE_EMISE" });
    expect(await owner.db.select().from(invoicePayments).where(eq(invoicePayments.invoiceId, d.id))).toEqual([]);
  });
});
