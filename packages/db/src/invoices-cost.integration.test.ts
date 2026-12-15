import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CatalogItemInput, FrozenInvoice, InvoiceDraftInput } from "@timbak/shared";
import { parsePeriod } from "@timbak/shared";
import { getAnalytics } from "./analytics.js";
import { createCatalogItem, updateCatalogItem } from "./catalog.js";
import { putInvoiceSettings } from "./invoice-settings.js";
import { createInvoiceDraft, getInvoice, issueCreditNote, issueInvoice } from "./invoices.js";
import { withOrgContext } from "./org-context.js";
import { createClient } from "./quotes.js";
import { invoiceLines } from "./schema/index.js";
import { appDb, ownerDb, seedQuoteReadyOrg, type SeededOrg } from "./test-helpers.js";

/*
 * T2.6 étape 1 (ADR-036) — prix d'achat figé à l'émission : le prix (ou son absence) est recopié sur chaque ligne et ne
 * suit plus le catalogue ; il n'apparaît jamais sur la copie figée qui sert au PDF.
 */
const owner = ownerDb();
const app = appDb();
let O: SeededOrg;
const as = <T>(fn: Parameters<typeof withOrgContext<T>>[2]) => withOrgContext<T>(app.db, { orgId: O.orgId, userId: O.adminId, role: "ADMIN" }, fn);
const NOW = new Date("2026-12-13T10:00:00Z");
const TODAY = "2026-12-13";
const frozenSeen: FrozenInvoice[] = [];
const fakePdf = async (f: FrozenInvoice) => {
  frozenSeen.push(f);
  return new TextEncoder().encode(`%PDF-1.7 ${f.number} ${f.totalTtcCents}`.padEnd(200, "x"));
};
const deps = () => ({ now: NOW, userId: O.adminId, buildPdf: fakePdf });
let clientId: string;

beforeAll(async () => {
  O = await seedQuoteReadyOrg(owner, "Cost");
  await as((tx) =>
    putInvoiceSettings(tx, { paymentDays: 30, latePenaltyText: "Pénalités de retard : trois fois le taux d'intérêt légal", discountText: "néant", vatNumber: "FR83404833048", vatNumberConfirmed: true, shareCapitalCents: null, registration: null, vatOnDebits: false, approvedCenter: false }),
  );
  clientId = (await as((tx) => createClient(tx, { name: "M. Hoarau", email: null, phone: null, addressLine1: "12 chemin", addressLine2: null, postalCode: "97460", city: "Saint-Paul", kind: "PARTICULIER", siren: null }, O.adminId))).id;
});
afterAll(async () => {
  await app.close();
  await owner.close();
});

const itemInput = (o: Partial<CatalogItemInput>): CatalogItemInput => ({ kind: "ARTICLE", label: `Article ${crypto.randomUUID().slice(0, 8)}`, reference: null, unit: "PIECE", unitPriceCents: 3_000, vatCategory: "NORMAL", purchasePriceCents: null, ...o });
async function item(o: Partial<CatalogItemInput>): Promise<string> {
  const r = await as((tx) => createCatalogItem(tx, itemInput(o), O.adminId));
  if ("error" in r) throw new Error(r.error);
  return r.id;
}
const line = (o: Partial<InvoiceDraftInput["lines"][number]> = {}): InvoiceDraftInput["lines"][number] => ({ catalogItemId: null, label: "Pose", unit: "HEURE", qtyMilli: 1_000, unitPriceCents: 4_500, vatCategory: "NORMAL", nature: "SERVICE", ...o });
async function issued(lines: InvoiceDraftInput["lines"]): Promise<string> {
  const d = await as((tx) => createInvoiceDraft(tx, { clientId, site: null, operationDate: TODAY, purchaseOrder: null, paymentDays: 30, note: null, lines }, O.adminId));
  if ("error" in d) throw new Error(d.error);
  const r = await as(async (tx) => {
    const seen = await getInvoice(tx, d.id, TODAY);
    return issueInvoice(tx, d.id, { ...deps(), seen: { updatedAt: seen!.updatedAt, totalTtcCents: seen!.totalTtcCents } });
  });
  if ("error" in r) throw new Error(r.error);
  return d.id;
}
const costs = async (invoiceId: string) =>
  (await owner.db.select({ p: invoiceLines.purchasePriceHtCents, f: invoiceLines.costFrozen, pos: invoiceLines.position, id: invoiceLines.id }).from(invoiceLines).where(eq(invoiceLines.invoiceId, invoiceId)))
    .sort((a, b) => a.pos - b.pos);

describe("prix d'achat figé à l'émission", () => {
  it("article même unité → prix figé ; unité différente ou ligne libre → aucun prix ; toutes figées", async () => {
    const piece = await item({ purchasePriceCents: 1_200 });
    const m2 = await item({ unit: "M2", purchasePriceCents: 800 });
    const id = await issued([
      line({ catalogItemId: piece, label: "Radiateur", unit: "PIECE", qtyMilli: 2_000, unitPriceCents: 3_000, nature: "BIEN" }),
      line({ catalogItemId: m2, label: "Carrelage posé", unit: "FORFAIT", qtyMilli: 1_000, unitPriceCents: 50_000, nature: "BIEN" }),
      line(),
    ]);
    expect((await costs(id)).map((c) => [c.p, c.f])).toEqual([
      [1_200, true],
      [null, true],
      [null, true],
    ]);
    // Le catalogue change : la facture émise garde son prix, et l'absence de prix reste une absence.
    await as((tx) => updateCatalogItem(tx, piece, itemInput({ purchasePriceCents: 1_500 })));
    expect((await costs(id))[0]!.p).toBe(1_200);
    // Jamais sur la copie figée qui sert au PDF et à la plateforme.
    expect(JSON.stringify(frozenSeen.at(-1))).not.toMatch(/purchasePrice|costFrozen|\b1200\b|achat/i);
  });

  it("article à 0 € d'achat : 0 est un vrai prix", async () => {
    const free = await item({ purchasePriceCents: 0 });
    const id = await issued([line({ catalogItemId: free, unit: "PIECE", nature: "BIEN" })]);
    expect((await costs(id)).map((c) => [c.p, c.f])).toEqual([[0, true]]);
  });

  it("article sans prix d'achat ce jour-là : figé sans prix, même si un prix est ajouté ensuite", async () => {
    const none = await item({ purchasePriceCents: null });
    const id = await issued([line({ catalogItemId: none, unit: "PIECE", nature: "BIEN" })]);
    await as((tx) => updateCatalogItem(tx, none, itemInput({ purchasePriceCents: 700 })));
    expect((await costs(id)).map((c) => [c.p, c.f])).toEqual([[null, true]]);
  });

  it("avoir : chaque ligne recopie l'état de sa ligne d'origine", async () => {
    const piece = await item({ purchasePriceCents: 1_000 });
    const id = await issued([line({ catalogItemId: piece, unit: "PIECE", qtyMilli: 3_000, nature: "BIEN" })]);
    await as((tx) => updateCatalogItem(tx, piece, itemInput({ purchasePriceCents: 9_999 })));
    const [orig] = await costs(id);
    const r = await as((tx) => issueCreditNote(tx, id, { mode: "LIGNES", lines: [{ lineId: orig!.id, qtyMilli: 1_000, backToStock: false }] }, deps()));
    if ("error" in r) throw new Error(r.error);
    expect((await costs(r.id)).map((c) => [c.p, c.f])).toEqual([[1_000, true]]);
    // Lu par l'analyse d'activité : l'avoir retire ses ventes et sa marge de l'article (T2.6, Review Focus 1).
    const { figures, facts } = await as((tx) => getAnalytics(tx, parsePeriod("2026-12-01", "2026-12-31")!, TODAY));
    expect(facts.docs.find((d) => d.id === r.id)?.creditedKind).toBe("FACTURE");
    const row = figures.items.rows.find((x) => x.key === piece)!;
    expect([row.salesCents, row.marginCents]).toEqual([9_000, 7_000]); // 3 × 45 € − 1 × 45 € ; marge 3 × 35 € − 35 €
  });

  it("avoir sur une facture d'avant l'étape 1 : reste non figé et suit sa ligne d'origine", async () => {
    const piece = await item({ purchasePriceCents: 1_000 });
    const id = await issued([line({ catalogItemId: piece, unit: "PIECE", qtyMilli: 2_000, nature: "BIEN" })]);
    // Simule une facture émise avant la migration 0022 : ligne non figée, sans prix.
    await owner.db.transaction(async (t) => {
      await t.execute(sql`alter table invoice_lines disable trigger invoice_lines_guard`);
      await t.execute(sql`update invoice_lines set purchase_price_ht_cents = null, cost_frozen = false where invoice_id = ${id}`);
      await t.execute(sql`alter table invoice_lines enable always trigger invoice_lines_guard`);
    });
    const [orig] = await costs(id);
    const r = await as((tx) => issueCreditNote(tx, id, { mode: "TOUT" }, deps()));
    if ("error" in r) throw new Error(r.error);
    expect((await costs(r.id)).map((c) => [c.p, c.f])).toEqual([[null, false]]);
    expect(orig!.f).toBe(false);
  });
});
