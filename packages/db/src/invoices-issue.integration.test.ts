import { createHash } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FrozenInvoice, InvoiceDraftInput } from "@timbak/shared";
import { createCatalogItem, recordStockMovement } from "./catalog.js";
import { putInvoiceSettings, setCounterStart } from "./invoice-settings.js";
import { createInvoiceDraft, draftFromQuote, getInvoice, InvoiceStockError, issueInvoice, saveInvoiceDraft, type IssueDeps } from "./invoices.js";
import { withOrgContext, type OrgContext } from "./org-context.js";
import { acceptQuote, cancelQuote, createClient, createDraft, getQuote, signQuote } from "./quotes.js";
import { auditLogs, invoiceDocuments, invoiceLines, invoices, organizationTaxSettings, organizations, stockLevels, stockMovements } from "./schema/index.js";
import { appDb, countAs, fakeQuotePdf, ownerDb, seedOrg, seedQuoteReadyOrg, type SeededOrg } from "./test-helpers.js";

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
const fakePdf = async (f: FrozenInvoice) => new TextEncoder().encode(`%PDF-1.7 ${f.number} ${f.totalTtcCents} ${f.mentions.franchise ?? ""}`.padEnd(200, "x"));

/** Entreprise prête à facturer : identité, TVA, numéro de TVA confirmé. */
async function readyOrg(label: string, o: { territory?: "FR_METRO" | "REUNION"; chargesVat?: "YES" | "NO" } = {}): Promise<SeededOrg> {
  const org = await seedQuoteReadyOrg(owner, label);
  // Les confirmations de taux sont en ajout seulement : la plus récente fait foi.
  if (o.territory || o.chargesVat)
    await owner.db.insert(organizationTaxSettings).values({ organizationId: org.orgId, territory: o.territory ?? "FR_METRO", isMicro: false, microActivity: null, cfpCategory: null, vlOption: null, activityStart: null, chargesVat: o.chargesVat ?? "YES", confirmedRates: [], confirmedBy: org.adminId, confirmedAt: new Date(Date.now() + 1000) });
  await as(org, (tx) =>
    putInvoiceSettings(tx, { paymentDays: 30, latePenaltyText: "Pénalités de retard : trois fois le taux d'intérêt légal", discountText: "néant", vatNumber: "FR83404833048", vatNumberConfirmed: true, shareCapitalCents: null, registration: null, vatOnDebits: false, approvedCenter: false }),
  );
  return org;
}
async function newClient(o: SeededOrg): Promise<string> {
  return (await as(o, (tx) => createClient(tx, { name: "M. Hoarau", email: "hoarau@exemple.fr", phone: null, addressLine1: "12 chemin des Barreaux", addressLine2: null, postalCode: "97460", city: "Saint-Paul", kind: "PROFESSIONNEL", siren: "732829320" }, o.adminId))).id;
}
async function newArticle(o: SeededOrg, stock: number): Promise<string> {
  const r = await as(o, (tx) => createCatalogItem(tx, { kind: "ARTICLE", label: `Radiateur ${crypto.randomUUID().slice(0, 8)}`, reference: null, unit: "PIECE", unitPriceCents: 18_900, vatCategory: "NORMAL", purchasePriceCents: null }, o.adminId));
  if ("error" in r) throw new Error(r.error);
  if (stock > 0) await as(o, (tx) => recordStockMovement(tx, { itemId: r.id, kind: "RECEPTION", qtyMilli: stock }));
  return r.id;
}
const draftInput = (clientId: string, lines: InvoiceDraftInput["lines"], operationDate = TODAY): InvoiceDraftInput => ({ clientId, site: null, operationDate, purchaseOrder: null, paymentDays: 30, note: null, lines });
const pose = { catalogItemId: null, label: "Pose", unit: "HEURE" as const, qtyMilli: 1_000, unitPriceCents: 4_500, vatCategory: "NORMAL" as const, nature: "SERVICE" as const };
async function newDraft(o: SeededOrg, lines: InvoiceDraftInput["lines"] = [pose], clientId?: string): Promise<string> {
  const r = await as(o, async (tx) => createInvoiceDraft(tx, draftInput(clientId ?? (await newClient(o)), lines), o.adminId));
  if ("error" in r) throw new Error(r.error);
  return r.id;
}
/** Émet comme l'écran : version et total vus à l'aperçu. */
function issue(o: SeededOrg, id: string, over: Partial<IssueDeps> = {}) {
  return withOrgContext(app.db, asAdmin(o), async (tx) => {
    const seen = await getInvoice(tx, id, TODAY);
    return issueInvoice(tx, id, { now: NOW, userId: o.adminId, seen: { updatedAt: seen?.updatedAt ?? "", totalTtcCents: seen?.totalTtcCents ?? 0 }, buildPdf: fakePdf, ...over });
  });
}
const level = async (itemId: string) => {
  const [l] = await owner.db.select().from(stockLevels).where(eq(stockLevels.itemId, itemId));
  return { physical: Number(l?.physicalMilli ?? 0), reserved: Number(l?.reservedMilli ?? 0) };
};
const quoteReservation = async (quoteId: string, itemId: string) => {
  const rows = await owner.db.select({ r: stockMovements.reservedDeltaMilli }).from(stockMovements).where(and(eq(stockMovements.sourceKind, "DEVIS"), eq(stockMovements.sourceId, quoteId), eq(stockMovements.itemId, itemId)));
  return rows.reduce((s, r) => s + Number(r.r), 0);
};
/** Devis accepté (réserve `qty` de l'article), puis brouillon de facture recopié. */
async function acceptedQuote(o: SeededOrg, itemId: string, qty: number): Promise<{ quoteId: string; clientId: string }> {
  const clientId = await newClient(o);
  return as(o, async (tx) => {
    const d = await createDraft(tx, { clientId, site: null, note: null, validityDays: 30, depositBp: null, lines: [{ catalogItemId: itemId, label: "Radiateur", unit: "PIECE", qtyMilli: qty, unitPriceCents: 18_900, vatCategory: "NORMAL" }] }, o.adminId);
    if ("error" in d) throw new Error(d.error);
    const seen = await getQuote(tx, d.id, TODAY);
    const s = await signQuote(tx, d.id, { now: NOW, buildPdf: fakeQuotePdf, seen: { updatedAt: seen!.updatedAt, totalTtcCents: seen!.totalTtcCents } });
    if ("error" in s) throw new Error(s.error);
    await acceptQuote(tx, d.id);
    return { quoteId: d.id, clientId };
  });
}

describe("émission d'une facture", () => {
  let A: SeededOrg;
  beforeAll(async () => {
    A = await readyOrg("EmitA");
  });

  it("émission : numéro, dates, totaux figés, PDF et empreinte au journal ; facture immuable", async () => {
    const id = await newDraft(A);
    const r = await issue(A, id);
    if ("error" in r) throw new Error(r.error);
    expect(r.number).toMatch(/^F-2026-\d{4}$/);
    const inv = await as(A, (tx) => getInvoice(tx, id, TODAY));
    expect(inv).toMatchObject({ status: "EMISE", issuedOn: TODAY, dueOn: "2027-01-12", operationNature: "SERVICES", totalHtCents: 4_500, totalVatCents: 900, totalTtcCents: 5_400, state: "A_PAYER", hasPdf: true, issueBlockers: [] });
    expect(inv!.lines[0]).toMatchObject({ vatBp: 2000, lineTotalCents: 4_500, creditableQtyMilli: 1_000 });
    const [doc] = await owner.db.select().from(invoiceDocuments).where(eq(invoiceDocuments.invoiceId, id));
    expect(doc!.sha256).toBe(createHash("sha256").update(doc!.pdf).digest("hex"));
    expect(r.sha256).toBe(doc!.sha256);
    const [log] = await owner.db.select().from(auditLogs).where(and(eq(auditLogs.entityId, id), eq(auditLogs.action, "INVOICE_ISSUED")));
    expect(log).toMatchObject({ sha256: doc!.sha256, userId: A.adminId, entityType: "INVOICE" });
    await expect(as(A, (tx) => tx.update(invoices).set({ note: "changé" }).where(eq(invoices.id, id)))).rejects.toThrow();
  });

  it("50 émissions simultanées (10 connexions) : 0001 à 0050 sans trou ni doublon", async () => {
    const o = await readyOrg("Emit50");
    const clientId = await newClient(o);
    const ids: string[] = [];
    for (let i = 0; i < 50; i++) ids.push(await newDraft(o, [pose], clientId));
    // appDb : pool de 10 connexions.
    const results = await Promise.all(ids.map((id) => issue(o, id)));
    const numbers = results.map((r) => ("number" in r ? r.number : r.error)).sort();
    expect(numbers).toEqual(Array.from({ length: 50 }, (_, i) => `F-2026-${String(i + 1).padStart(4, "0")}`));
  });

  it("le PDF lève après l'attribution du numéro : rien n'est enregistré, le numéro suivant est le même", async () => {
    const o = await readyOrg("EmitErr");
    const itemId = await newArticle(o, 5_000);
    const id = await newDraft(o, [{ ...pose, catalogItemId: itemId, label: "Radiateur", unit: "PIECE", nature: "BIEN" }]);
    await expect(issue(o, id, { buildPdf: async () => { throw new Error("PDF cassé"); } })).rejects.toThrow("PDF cassé");
    expect(await countAs(owner, "invoice_counters", `organization_id = '${o.orgId}'`)).toBe(0);
    expect(await countAs(owner, "invoice_documents", `organization_id = '${o.orgId}'`)).toBe(0);
    expect(await countAs(owner, "audit_logs", `organization_id = '${o.orgId}' and action = 'INVOICE_ISSUED'`)).toBe(0);
    expect(await level(itemId)).toEqual({ physical: 5_000, reserved: 0 });
    expect((await as(o, (tx) => getInvoice(tx, id, TODAY)))!.status).toBe("BROUILLON");
    const r = await issue(o, id);
    expect("number" in r && r.number).toBe("F-2026-0001");
  });

  it("le stock lève après l'attribution du numéro : rien n'est enregistré, le numéro suivant est le même", async () => {
    const o = await readyOrg("EmitStk");
    const itemId = await newArticle(o, 5_000);
    // Ligne en kilos sur un article compté à la pièce : le mouvement de stock est refusé pendant l'émission.
    const id = await newDraft(o, [{ ...pose, catalogItemId: itemId, label: "Radiateur", unit: "KG", qtyMilli: 1_500, nature: "BIEN" }]);
    await expect(issue(o, id)).rejects.toBeInstanceOf(InvoiceStockError);
    expect(await countAs(owner, "invoice_counters", `organization_id = '${o.orgId}'`)).toBe(0);
    expect(await countAs(owner, "invoice_documents", `organization_id = '${o.orgId}'`)).toBe(0);
    expect(await level(itemId)).toEqual({ physical: 5_000, reserved: 0 });
    const ok = await newDraft(o);
    const r = await issue(o, ok);
    expect("number" in r && r.number).toBe("F-2026-0001");
  });

  it("entreprise sans SIRET : IDENTITE_MANQUANTE, rien n'est émis", async () => {
    const o = await readyOrg("EmitSiret");
    await owner.db.update(organizations).set({ siret: null }).where(eq(organizations.id, o.orgId));
    const id = await newDraft(o);
    expect(await issue(o, id)).toEqual({ error: "IDENTITE_MANQUANTE" });
  });

  it("mouvement de stock pendant qu'une ligne de facture référence l'article : pas d'attente (verrou sans clé)", async () => {
    const o = await readyOrg("EmitLock");
    const itemId = await newArticle(o, 5_000);
    // Une autre transaction tient le verrou posé par une clé étrangère (insertion d'une ligne qui référence l'article).
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const isLocked = new Promise<void>((r) => (locked = r));
    const holder = as(o, async (tx) => {
      await tx.execute(sql`select id from catalog_items where id = ${itemId} for key share`);
      locked();
      await held;
    });
    await isLocked;
    try {
      const r = await as(o, async (tx) => {
        await tx.execute(sql`set local lock_timeout = '1s'`);
        return recordStockMovement(tx, { itemId, kind: "RECEPTION", qtyMilli: 1_000 });
      });
      expect("level" in r && r.level.physicalMilli).toBe(6_000);
    } finally {
      release();
      await holder;
    }
  });

  it("double clic : la 2e émission reçoit PAS_UN_BROUILLON ; brouillon modifié depuis l'aperçu : FACTURE_CHANGEE", async () => {
    const id = await newDraft(A);
    const [r1, r2] = await Promise.all([issue(A, id), issue(A, id)]);
    expect([r1, r2].filter((r) => "number" in r)).toHaveLength(1);
    expect([r1, r2].filter((r) => "error" in r)).toEqual([{ error: "PAS_UN_BROUILLON" }]);

    const id2 = await newDraft(A);
    const seen = await as(A, (tx) => getInvoice(tx, id2, TODAY));
    await as(A, async (tx) => saveInvoiceDraft(tx, id2, draftInput(seen!.client!.id, [{ ...pose, qtyMilli: 2_000 }])));
    const stale = await as(A, (tx) => issueInvoice(tx, id2, { now: NOW, userId: A.adminId, seen: { updatedAt: seen!.updatedAt, totalTtcCents: seen!.totalTtcCents }, buildPdf: fakePdf }));
    expect(stale).toEqual({ error: "FACTURE_CHANGEE" });
    const fresh = await as(A, (tx) => getInvoice(tx, id2, TODAY));
    expect(await as(A, (tx) => issueInvoice(tx, id2, { now: NOW, userId: A.adminId, seen: { updatedAt: fresh!.updatedAt, totalTtcCents: fresh!.totalTtcCents + 1 }, buildPdf: fakePdf }))).toEqual({ error: "FACTURE_CHANGEE" });
  });

  it("numéro de départ 41 → F-2026-0042", async () => {
    const o = await readyOrg("Emit41");
    expect(await as(o, (tx) => setCounterStart(tx, { series: "F", year: 2026, lastNumber: 41 }))).toBe("OK");
    const r = await issue(o, await newDraft(o));
    expect("number" in r && r.number).toBe("F-2026-0042");
  });

  it("La Réunion, 01/01 à 00 h 30 locale : F-2027-0001 daté du 01/01/2027, mention de franchise selon la date", async () => {
    const o = await readyOrg("EmitRun", { territory: "REUNION", chargesVat: "NO" });
    const id = await newDraft(o, [pose]);
    await as(o, (tx) => tx.update(invoices).set({ operationDate: "2026-12-31" }).where(eq(invoices.id, id)));
    let printed = "";
    const now = new Date("2026-12-31T20:30:00Z");
    const r = await withOrgContext(app.db, asAdmin(o), async (tx) => {
      const seen = await getInvoice(tx, id, "2027-01-01");
      return issueInvoice(tx, id, { now, userId: o.adminId, seen: { updatedAt: seen!.updatedAt, totalTtcCents: seen!.totalTtcCents }, buildPdf: async (f) => ((printed = f.mentions.franchise ?? ""), fakePdf(f)) });
    });
    expect("number" in r && r.number).toBe("F-2027-0001");
    const [row] = await owner.db.select().from(invoices).where(eq(invoices.id, id));
    expect(row).toMatchObject({ issuedOn: "2027-01-01", year: 2027, chargesVat: false, totalVatCents: 0 });
    // Hors métropole, la référence 293 B est gardée (tolérée jusqu'au 30/06/2028).
    expect(printed).toBe("TVA non applicable, article 293 B du CGI");
  });

  it("taux relus à la date des travaux : une catégorie supprimée au 01/01/2027 reste facturable pour des travaux de 2026", async () => {
    const o = await readyOrg("EmitRate", { territory: "REUNION" });
    const clientId = await newClient(o);
    const id = await as(o, async (tx) => {
      const d = await createInvoiceDraft(tx, draftInput(clientId, [{ ...pose, vatCategory: "DOM_1_75" }], "2026-12-28"), o.adminId);
      if ("error" in d) throw new Error(d.error);
      return d.id;
    });
    const now = new Date("2027-01-05T08:00:00Z");
    const r = await withOrgContext(app.db, asAdmin(o), async (tx) => {
      const seen = await getInvoice(tx, id, "2027-01-05");
      expect(seen!.issueBlockers).toEqual([]);
      return issueInvoice(tx, id, { now, userId: o.adminId, seen: { updatedAt: seen!.updatedAt, totalTtcCents: seen!.totalTtcCents }, buildPdf: fakePdf });
    });
    expect("number" in r && r.number).toBe("F-2027-0001");
    const inv = await as(o, (tx) => getInvoice(tx, id, "2027-01-05"));
    expect(inv!.lines[0]!.vatBp).toBe(175);
  });

  it("chaque blocage renvoie son code", async () => {
    const o = await seedQuoteReadyOrg(owner, "EmitBlk");
    await owner.db.update(organizations).set({ legalFormCode: "5499" }).where(eq(organizations.id, o.orgId));
    const c = await as(o, (tx) => createClient(tx, { name: "X", email: null, phone: null, addressLine1: null, addressLine2: null, postalCode: null, city: null }, o.adminId));
    const id = await as(o, async (tx) => {
      const d = await createInvoiceDraft(tx, draftInput(c.id, [], "2025-01-01"), o.adminId);
      if ("error" in d) throw new Error(d.error);
      return d.id;
    });
    expect(await issue(o, id)).toEqual({ error: "CLIENT_INCOMPLET" });
    const inv = await as(o, (tx) => getInvoice(tx, id, TODAY));
    expect(inv!.issueBlockers).toEqual(["CLIENT_INCOMPLET", "TVA_NUMERO_MANQUANT", "CAPITAL_MANQUANT", "AUCUNE_LIGNE", "DATE_TRAVAUX_INVALIDE"]);
    // Entreprise sans taux confirmés ni identité.
    const bare = await seedOrg(owner, "EmitBare");
    const bareId = await as(bare, async (tx) => {
      const d = await createInvoiceDraft(tx, draftInput(null as unknown as string, [pose]), bare.adminId);
      if ("error" in d) throw new Error(d.error);
      return d.id;
    });
    expect((await as(bare, (tx) => getInvoice(tx, bareId, TODAY)))!.issueBlockers).toEqual(["CLIENT_INCOMPLET", "TAUX_NON_CONFIRMES", "IDENTITE_MANQUANTE"]);
  });
});

describe("sortie de stock à l'émission", () => {
  let S: SeededOrg;
  beforeAll(async () => {
    S = await readyOrg("EmitStock");
  });

  it("devis accepté (réservé 2), facturé 3 : réservé 0, physique −3, réservation du devis = 0", async () => {
    const itemId = await newArticle(S, 10_000);
    const { quoteId } = await acceptedQuote(S, itemId, 2_000);
    expect(await level(itemId)).toEqual({ physical: 10_000, reserved: 2_000 });
    const d = await as(S, (tx) => draftFromQuote(tx, quoteId, S.adminId, TODAY));
    if ("error" in d) throw new Error(d.error);
    const inv = await as(S, (tx) => getInvoice(tx, d.id, TODAY));
    await as(S, (tx) => saveInvoiceDraft(tx, d.id, draftInput(inv!.client!.id, [{ catalogItemId: itemId, label: "Radiateur", unit: "PIECE", qtyMilli: 3_000, unitPriceCents: 18_900, vatCategory: "NORMAL", nature: "BIEN" }])));
    const r = await issue(S, d.id);
    if ("error" in r) throw new Error(r.error);
    expect(await level(itemId)).toEqual({ physical: 7_000, reserved: 0 });
    expect(await quoteReservation(quoteId, itemId)).toBe(0);
    const moves = await owner.db.select({ kind: stockMovements.kind, src: stockMovements.sourceKind, p: stockMovements.physicalDeltaMilli }).from(stockMovements).where(and(eq(stockMovements.itemId, itemId)));
    expect(moves.filter((m) => m.kind === "SORTIE_RESERVEE")).toEqual([{ kind: "SORTIE_RESERVEE", src: "DEVIS", p: -2_000 }]);
    expect(moves.filter((m) => m.kind === "SORTIE_DIRECTE")).toEqual([{ kind: "SORTIE_DIRECTE", src: "FACTURE", p: -1_000 }]);
    // Devis facturé : l'annuler est refusé.
    expect(await as(S, (tx) => cancelQuote(tx, quoteId))).toBe("FACTURE_EXISTE");
  });

  it("devis accepté (réservé 2), facturé 1 : 1 sorti de la réservation, 1 libéré", async () => {
    const itemId = await newArticle(S, 10_000);
    const { quoteId } = await acceptedQuote(S, itemId, 2_000);
    const d = await as(S, (tx) => draftFromQuote(tx, quoteId, S.adminId, TODAY));
    if ("error" in d) throw new Error(d.error);
    const inv = await as(S, (tx) => getInvoice(tx, d.id, TODAY));
    await as(S, (tx) => saveInvoiceDraft(tx, d.id, draftInput(inv!.client!.id, [{ catalogItemId: itemId, label: "Radiateur", unit: "PIECE", qtyMilli: 1_000, unitPriceCents: 18_900, vatCategory: "NORMAL", nature: "BIEN" }])));
    await issue(S, d.id);
    expect(await level(itemId)).toEqual({ physical: 9_000, reserved: 0 });
    expect(await quoteReservation(quoteId, itemId)).toBe(0);
  });

  it("sans devis : sortie directe (stock négatif permis) ; prestations et lignes libres : rien", async () => {
    const itemId = await newArticle(S, 0);
    const id = await newDraft(S, [{ catalogItemId: itemId, label: "Radiateur", unit: "PIECE", qtyMilli: 2_000, unitPriceCents: 18_900, vatCategory: "NORMAL", nature: "BIEN" }, pose]);
    await issue(S, id);
    expect(await level(itemId)).toEqual({ physical: -2_000, reserved: 0 });
    const [m] = await owner.db.select().from(stockMovements).where(eq(stockMovements.itemId, itemId));
    expect(m).toMatchObject({ kind: "SORTIE_DIRECTE", sourceKind: "FACTURE", sourceId: id });
  });

  it("deux factures A,B et B,A émises en même temps : pas d'interblocage", async () => {
    const a = await newArticle(S, 10_000);
    const b = await newArticle(S, 10_000);
    const line = (itemId: string) => ({ catalogItemId: itemId, label: "Article", unit: "PIECE" as const, qtyMilli: 1_000, unitPriceCents: 1_000, vatCategory: "NORMAL" as const, nature: "BIEN" as const });
    const x = await newDraft(S, [line(a), line(b)]);
    const y = await newDraft(S, [line(b), line(a)]);
    const rs = await Promise.all([issue(S, x), issue(S, y)]);
    expect(rs.every((r) => "number" in r)).toBe(true);
    expect(await level(a)).toEqual({ physical: 8_000, reserved: 0 });
    expect(await level(b)).toEqual({ physical: 8_000, reserved: 0 });
  });

  it("devis déjà facturé par une autre facture : DEVIS_DEJA_FACTURE à l'émission", async () => {
    const itemId = await newArticle(S, 10_000);
    const { quoteId, clientId } = await acceptedQuote(S, itemId, 1_000);
    const d = await as(S, (tx) => draftFromQuote(tx, quoteId, S.adminId, TODAY));
    if ("error" in d) throw new Error(d.error);
    expect("number" in (await issue(S, d.id))).toBe(true);
    // Un second brouillon lié au même devis, glissé directement en base (l'écran ne le permet pas).
    const otherId = await as(S, async (tx) => {
      const [o] = await tx.insert(invoices).values({ organizationId: S.orgId, kind: "FACTURE", clientId, quoteId, operationDate: TODAY, paymentDays: 30, createdBy: S.adminId }).returning({ id: invoices.id });
      await tx.insert(invoiceLines).values({ organizationId: S.orgId, invoiceId: o!.id, position: 0, label: "Pose", unit: "HEURE", qtyMilli: 1_000, unitPriceCents: 4_500, vatCategory: "NORMAL", nature: "SERVICE" });
      return o!.id;
    });
    expect(await issue(S, otherId)).toEqual({ error: "DEVIS_DEJA_FACTURE" });
  });
});
