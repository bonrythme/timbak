import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createCatalogItem } from "./catalog.js";
import { getInvoiceSettings, getInvoiceSettingsDto, putInvoiceSettings, setCounterStart } from "./invoice-settings.js";
import { createInvoiceDraft, deleteInvoiceDraft, draftFromQuote, getInvoice, listInvoices, liveInvoiceForQuote, saveInvoiceDraft } from "./invoices.js";
import { withOrgContext, type OrgContext } from "./org-context.js";
import { acceptQuote, createClient, createDraft, getClient, getQuote, signQuote } from "./quotes.js";
import { clients, invoiceCounters } from "./schema/index.js";
import { appDb, fakeQuotePdf, ownerDb, seedQuoteReadyOrg, type SeededOrg } from "./test-helpers.js";

const owner = ownerDb();
const app = appDb();
let A: SeededOrg;

const asAdmin = (o: SeededOrg): OrgContext => ({ orgId: o.orgId, userId: o.adminId, role: "ADMIN" });
const as = <T>(o: SeededOrg, fn: Parameters<typeof withOrgContext<T>>[2]) => withOrgContext<T>(app.db, asAdmin(o), fn);
const NOW = new Date("2026-12-13T10:00:00Z");
const TODAY = "2026-12-13";
const client = { name: "M. Hoarau", email: null, phone: null, addressLine1: "12 chemin des Barreaux", addressLine2: null, postalCode: "97460", city: "Saint-Paul" };

beforeAll(async () => {
  A = await seedQuoteReadyOrg(owner, "FactA");
});
afterAll(async () => {
  await app.close();
  await owner.close();
});

/** Devis signé (un article du catalogue, une ligne libre), accepté ou non. */
async function signedQuote(o: SeededOrg, accept: boolean): Promise<{ quoteId: string; clientId: string }> {
  return as(o, async (tx) => {
    const c = await createClient(tx, { ...client, kind: "PROFESSIONNEL", siren: null }, o.adminId);
    const item = await createCatalogItem(tx, { kind: "ARTICLE", label: `Radiateur ${crypto.randomUUID().slice(0, 6)}`, reference: null, unit: "PIECE", unitPriceCents: 18_900, vatCategory: "NORMAL", purchasePriceCents: null }, o.adminId);
    if ("error" in item) throw new Error(item.error);
    const d = await createDraft(
      tx,
      {
        clientId: c.id,
        site: "Maison",
        note: null,
        validityDays: 30,
        depositBp: null,
        lines: [
          { catalogItemId: item.id, label: "Radiateur 1500 W", unit: "PIECE", qtyMilli: 2_000, unitPriceCents: 18_900, vatCategory: "NORMAL" },
          { catalogItemId: null, label: "Pose", unit: "HEURE", qtyMilli: 3_000, unitPriceCents: 4_500, vatCategory: "NORMAL" },
        ],
      },
      o.adminId,
    );
    if ("error" in d) throw new Error(d.error);
    const seen = await getQuote(tx, d.id, TODAY);
    const s = await signQuote(tx, d.id, { now: NOW, buildPdf: fakeQuotePdf, seen: { updatedAt: seen!.updatedAt, totalTtcCents: seen!.totalTtcCents } });
    if ("error" in s) throw new Error(s.error);
    if (accept) await acceptQuote(tx, d.id);
    return { quoteId: d.id, clientId: c.id };
  });
}

describe("brouillons de facture", () => {
  it("depuis un devis accepté : client, lieu, lignes et nature recopiés ; date des travaux = aujourd'hui", async () => {
    const { quoteId, clientId } = await signedQuote(A, true);
    const r = await as(A, (tx) => draftFromQuote(tx, quoteId, A.adminId, TODAY));
    if ("error" in r) throw new Error(r.error);
    const inv = await as(A, (tx) => getInvoice(tx, r.id, TODAY));
    expect(inv).toMatchObject({ kind: "FACTURE", status: "BROUILLON", number: null, state: null, site: "Maison", operationDate: TODAY, paymentDays: 30, quote: { id: quoteId } });
    expect(inv!.client!.id).toBe(clientId);
    expect(inv!.lines.map((l) => [l.label, l.nature, l.stocked])).toEqual([
      ["Radiateur 1500 W", "BIEN", true],
      ["Pose", "SERVICE", false],
    ]);
    expect(inv!.totalHtCents).toBe(51_300);
    // Pas de numéro de TVA confirmé : bloquant pour une entreprise qui facture la TVA ; client pro sans SIREN : rappel.
    expect(inv!.issueBlockers).toEqual(["TVA_NUMERO_MANQUANT"]);
    expect(inv!.reminders).toEqual(["SIREN_MANQUANT"]);
    expect(await as(A, (tx) => liveInvoiceForQuote(tx, quoteId))).toBe(r.id);
  });

  it("deux demandes simultanées sur le même devis : un seul brouillon, l'autre DEVIS_DEJA_FACTURE", async () => {
    const { quoteId } = await signedQuote(A, true);
    const results = await Promise.all([as(A, (tx) => draftFromQuote(tx, quoteId, A.adminId, TODAY)), as(A, (tx) => draftFromQuote(tx, quoteId, A.adminId, TODAY))]);
    const ok = results.filter((r) => "id" in r);
    expect(ok).toHaveLength(1);
    expect(results.filter((r) => "error" in r)).toEqual([{ error: "DEVIS_DEJA_FACTURE" }]);
  });

  it("devis signé mais pas accepté → DEVIS_PAS_ACCEPTE ; devis inconnu → INTROUVABLE", async () => {
    const { quoteId } = await signedQuote(A, false);
    expect(await as(A, (tx) => draftFromQuote(tx, quoteId, A.adminId, TODAY))).toEqual({ error: "DEVIS_PAS_ACCEPTE" });
    expect(await as(A, (tx) => draftFromQuote(tx, crypto.randomUUID(), A.adminId, TODAY))).toEqual({ error: "INTROUVABLE" });
  });

  it("brouillon libre : créer, enregistrer, abandonner ; blocages précis", async () => {
    const created = await as(A, (tx) => createInvoiceDraft(tx, { clientId: null, site: null, operationDate: null, purchaseOrder: null, paymentDays: 0, note: null, lines: [] }, A.adminId));
    if ("error" in created) throw new Error(created.error);
    let inv = await as(A, (tx) => getInvoice(tx, created.id, TODAY));
    expect(inv!.issueBlockers).toEqual(["CLIENT_INCOMPLET", "TVA_NUMERO_MANQUANT", "AUCUNE_LIGNE", "DATE_TRAVAUX_INVALIDE"]);
    const c = await as(A, (tx) => createClient(tx, { ...client, kind: "PARTICULIER", siren: null }, A.adminId));
    expect(
      await as(A, (tx) =>
        saveInvoiceDraft(tx, created.id, {
          clientId: c.id,
          site: null,
          operationDate: "2026-12-20",
          purchaseOrder: "BC-12",
          paymentDays: 15,
          note: null,
          lines: [{ catalogItemId: null, label: "Dépannage", unit: "FORFAIT", qtyMilli: 1_000, unitPriceCents: 0, vatCategory: "NORMAL", nature: "SERVICE" }],
        }),
      ),
    ).toBe("OK");
    inv = await as(A, (tx) => getInvoice(tx, created.id, TODAY));
    expect(inv).toMatchObject({ purchaseOrder: "BC-12", paymentDays: 15 });
    // date des travaux dans le futur : bloquant ; ligne à 0 € : rappel.
    expect(inv!.issueBlockers).toEqual(["TVA_NUMERO_MANQUANT", "DATE_TRAVAUX_INVALIDE"]);
    expect(inv!.reminders).toEqual(["LIGNE_A_ZERO"]);
    expect((await as(A, (tx) => listInvoices(tx, TODAY))).some((i) => i.id === created.id && i.status === "BROUILLON")).toBe(true);
    expect(await as(A, (tx) => saveInvoiceDraft(tx, created.id, { clientId: crypto.randomUUID(), site: null, operationDate: null, purchaseOrder: null, paymentDays: 0, note: null, lines: [] }))).toBe("CLIENT_INTROUVABLE");
    expect(await as(A, (tx) => deleteInvoiceDraft(tx, created.id))).toBe("OK");
    expect(await as(A, (tx) => getInvoice(tx, created.id, TODAY))).toBeNull();
  });

  it("une fiche client d'avant T2.3 (sans type) se lit : type et SIREN vides, la facture est bloquée", async () => {
    const c = await as(A, (tx) => createClient(tx, client, A.adminId));
    await owner.db.update(clients).set({ kind: null }).where(eq(clients.id, c.id));
    expect(await as(A, (tx) => getClient(tx, c.id))).toMatchObject({ kind: null, siren: null });
    const d = await as(A, (tx) => createInvoiceDraft(tx, { clientId: c.id, site: null, operationDate: TODAY, purchaseOrder: null, paymentDays: 30, note: null, lines: [] }, A.adminId));
    if ("error" in d) throw new Error(d.error);
    expect((await as(A, (tx) => getInvoice(tx, d.id, TODAY)))!.issueBlockers).toContain("CLIENT_INCOMPLET");
  });
});

describe("réglages et numéro de départ", () => {
  it("réglages : valeurs par défaut, enregistrement, numéro de TVA proposé à partir du SIRET", async () => {
    const o = await seedQuoteReadyOrg(owner, "FactS");
    expect(await as(o, (tx) => getInvoiceSettings(tx))).toMatchObject({ paymentDays: 30, discountText: "néant", vatNumberConfirmed: false });
    const dto = await as(o, (tx) => getInvoiceSettingsDto(tx, 2026));
    expect(dto.proposedVatNumber).toMatch(/^FR\d{2}732829320$/);
    expect(dto.counterStartOpen).toBe(true);
    await as(o, (tx) =>
      putInvoiceSettings(tx, { paymentDays: 45, latePenaltyText: "Pénalités : 3 fois le taux légal", discountText: "néant", vatNumber: dto.proposedVatNumber, vatNumberConfirmed: true, shareCapitalCents: null, registration: "RM 974", vatOnDebits: false, approvedCenter: true }),
    );
    expect(await as(o, (tx) => getInvoiceSettings(tx))).toMatchObject({ paymentDays: 45, vatNumberConfirmed: true, registration: "RM 974", approvedCenter: true });
  });

  it("numéro de départ : une seule fois ; refusé une fois la numérotation commencée", async () => {
    const o = await seedQuoteReadyOrg(owner, "FactN");
    expect(await as(o, (tx) => setCounterStart(tx, { series: "F", year: 2026, lastNumber: 41 }))).toBe("OK");
    expect(await as(o, (tx) => setCounterStart(tx, { series: "F", year: 2026, lastNumber: 50 }))).toBe("NUMEROTATION_DEJA_COMMENCEE");
    expect((await as(o, (tx) => getInvoiceSettingsDto(tx, 2026))).counterStartOpen).toBe(false);
    const [c] = await owner.db.select().from(invoiceCounters).where(eq(invoiceCounters.organizationId, o.orgId));
    expect(c).toMatchObject({ lastSeq: 41 });

    // Une émission a déjà pris un rang cette année (compteur créé sans numéro de départ) : plus de réglage possible.
    const p = await seedQuoteReadyOrg(owner, "FactM");
    await as(p, (tx) => tx.insert(invoiceCounters).values({ organizationId: p.orgId, series: "F", year: 2027, lastSeq: 1 }));
    expect(await as(p, (tx) => setCounterStart(tx, { series: "F", year: 2027, lastNumber: 10 }))).toBe("NUMEROTATION_DEJA_COMMENCEE");
    // Les autres années restent réglables.
    expect(await as(p, (tx) => setCounterStart(tx, { series: "F", year: 2028, lastNumber: 3 }))).toBe("OK");
  });
});
