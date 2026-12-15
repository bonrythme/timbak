import { createHash } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { clientInputSchema, quoteDraftInputSchema, type CatalogItemInput, type FrozenQuote, type QuoteDraftInput } from "@timbak/shared";
import { createCatalogItem, recordStockMovement } from "./catalog.js";
import { withOrgContext, type OrgContext } from "./org-context.js";
import {
  acceptQuote,
  cancelQuote,
  correctQuote,
  createClient,
  createDraft,
  deleteDraft,
  getQuote,
  getQuotePdf,
  listQuotes,
  lockOrder,
  QuoteStockError,
  refuseQuote,
  saveDraft,
  signQuote,
} from "./quotes.js";
import {
  auditLogs,
  clients,
  leaderSignatures,
  organizationTaxSettings,
  organizations,
  quoteCounters,
  quoteDocuments,
  quoteLines,
  quoteSettings,
  quoteVatTotals,
  quotes,
  stockLevels,
} from "./schema/index.js";
import { appDb, ownerDb, seedOrg, type SeededOrg } from "./test-helpers.js";

const owner = ownerDb();
const app = appDb();
let A: SeededOrg;
let B: SeededOrg;

const asAdmin = (o: SeededOrg): OrgContext => ({ orgId: o.orgId, userId: o.adminId, role: "ADMIN" });
const asField = (o: SeededOrg): OrgContext => ({ orgId: o.orgId, userId: o.fieldId, role: "FIELD" });
const as = <T>(o: SeededOrg, fn: Parameters<typeof withOrgContext<T>>[2]) => withOrgContext<T>(app.db, asAdmin(o), fn);
const NOW = new Date("2026-12-13T10:00:00Z");
const TODAY = "2026-12-13";

/** PDF factice et reproductible : contient le numéro, pour vérifier qu'il reçoit bien les données figées. */
const fakePdf = async (f: FrozenQuote, png: Uint8Array) => new TextEncoder().encode(`%PDF-1.7 ${f.number} ${f.totalTtcCents} ${png.length} `.padEnd(200, "x"));
/** Signe comme le dirigeant devant l'aperçu : version et total lus juste avant. */
const sign = (o: SeededOrg, id: string, now = NOW) =>
  as(o, async (tx) => {
    const seen = await getQuote(tx, id, TODAY);
    return signQuote(tx, id, { now, buildPdf: fakePdf, seen: { updatedAt: seen?.updatedAt ?? "", totalTtcCents: seen?.totalTtcCents ?? 0 } });
  });

async function prepareOrg(label: string, o: { signature?: boolean; taxes?: "YES" | "NO" | null; identity?: boolean } = {}): Promise<SeededOrg> {
  const org = await seedOrg(owner, label);
  if (o.identity !== false) {
    await owner.db
      .update(organizations)
      .set({ legalName: `PLOMBERIE ${label}`, addressLine1: "12 RUE DES LILAS", postalCode: "97400", city: "SAINT-DENIS", siret: "73282932000074", legalFormCode: "1000" })
      .where(eq(organizations.id, org.orgId));
  }
  if (o.taxes !== null) {
    await owner.db.insert(organizationTaxSettings).values({
      organizationId: org.orgId,
      territory: "FR_METRO",
      isMicro: false,
      microActivity: null,
      cfpCategory: null,
      vlOption: null,
      activityStart: null,
      chargesVat: o.taxes ?? "YES",
      confirmedRates: [],
      confirmedBy: org.adminId,
    });
  }
  if (o.signature !== false) {
    const png = Buffer.alloc(64, 7);
    await owner.db.insert(leaderSignatures).values({ organizationId: org.orgId, userId: org.adminId, imagePng: png, source: "DRAWN", sha256: createHash("sha256").update(png).digest("hex") });
  }
  return org;
}

const item = (label: string, over: Partial<CatalogItemInput> = {}): CatalogItemInput => ({
  kind: "ARTICLE",
  label,
  reference: null,
  unit: "PIECE",
  unitPriceCents: 18_900,
  vatCategory: "NORMAL",
  purchasePriceCents: null,
  ...over,
});
async function newItem(o: SeededOrg, input: CatalogItemInput, stock = 0): Promise<string> {
  const r = await as(o, (tx) => createCatalogItem(tx, input, o.adminId));
  if ("error" in r) throw new Error(r.error);
  if (stock > 0) await as(o, (tx) => recordStockMovement(tx, { itemId: r.id, kind: "RECEPTION", qtyMilli: stock }));
  return r.id;
}
async function newClient(o: SeededOrg, name = "Mme Payet"): Promise<string> {
  return (await as(o, (tx) => createClient(tx, { name, email: null, phone: null, addressLine1: "1 chemin", addressLine2: null, postalCode: "97410", city: "Saint-Pierre" }, o.adminId))).id;
}
const draftOf = (clientId: string | null, lines: QuoteDraftInput["lines"], over: Partial<QuoteDraftInput> = {}): QuoteDraftInput => ({ clientId, site: null, note: null, validityDays: 30, depositBp: null, lines, ...over });
const line = (catalogItemId: string | null, qtyMilli: number, over: Partial<QuoteDraftInput["lines"][number]> = {}): QuoteDraftInput["lines"][number] => ({
  catalogItemId,
  label: "Radiateur 1500 W",
  unit: "PIECE",
  qtyMilli,
  unitPriceCents: 18_900,
  vatCategory: "NORMAL",
  ...over,
});
async function newDraft(o: SeededOrg, input: QuoteDraftInput): Promise<string> {
  const r = await as(o, (tx) => createDraft(tx, input, o.adminId));
  if ("error" in r) throw new Error(r.error);
  return r.id;
}
async function signedQuote(o: SeededOrg, lines: QuoteDraftInput["lines"]): Promise<string> {
  const id = await newDraft(o, draftOf(await newClient(o), lines));
  const r = await sign(o, id);
  if ("error" in r) throw new Error(r.error);
  return id;
}
const level = async (o: SeededOrg, itemId: string) => {
  const [l] = await as(o, (tx) => tx.select().from(stockLevels).where(eq(stockLevels.itemId, itemId)));
  return { physical: l?.physicalMilli ?? 0, reserved: l?.reservedMilli ?? 0 };
};

beforeAll(async () => {
  A = await prepareOrg("A");
  B = await prepareOrg("B");
});
afterAll(async () => {
  await app.close();
  await owner.close();
});

describe("devis : cloisonnement et rôles", () => {
  it("B ne voit ni les clients ni les devis de A ; le salarié de A ne voit rien des 8 tables", async () => {
    const id = await signedQuote(A, [line(null, 1_000)]);
    const tables = [clients, quoteSettings, quotes, quoteLines, quoteVatTotals, quoteCounters, quoteDocuments, auditLogs];
    for (const t of tables) {
      expect((await withOrgContext(app.db, asAdmin(B), (tx) => tx.select().from(t).where(sql`organization_id = ${A.orgId}`))).length).toBe(0);
      expect((await withOrgContext(app.db, asField(A), (tx) => tx.select().from(t))).length).toBe(0);
    }
    expect(await as(B, (tx) => getQuote(tx, id, TODAY))).toBeNull();
    expect(await as(A, (tx) => getQuote(tx, id, TODAY))).not.toBeNull();
  });

  it("le salarié ne peut rien écrire", async () => {
    await expect(withOrgContext(app.db, asField(A), (tx) => tx.insert(clients).values({ organizationId: A.orgId, name: "x", createdBy: A.fieldId }))).rejects.toThrow();
    await expect(withOrgContext(app.db, asField(A), (tx) => tx.insert(quotes).values({ organizationId: A.orgId, validityDays: 30, createdBy: A.fieldId }))).rejects.toThrow();
  });

  it("B ne peut pas rattacher un devis à un client ou un article de A", async () => {
    const clientA = await newClient(A);
    const itemA = await newItem(A, item("Article de A"));
    expect(await as(B, (tx) => createDraft(tx, draftOf(clientA, []), B.adminId))).toEqual({ error: "CLIENT_INTROUVABLE" });
    expect(await as(B, (tx) => createDraft(tx, draftOf(null, [line(itemA, 1_000)]), B.adminId))).toEqual({ error: "ARTICLE_INTROUVABLE" });
  });
});

describe("textes : l'écran et la base refusent les mêmes caractères", () => {
  it("codes 0 à 159 : accepté par le schéma partagé ⇔ accepté par la base (nom de client sur une ligne, note sur plusieurs)", async () => {
    const draftId = await newDraft(A, draftOf(null, []));
    const ok = (p: Promise<unknown>) => p.then(() => true, () => false);
    const mismatches: string[] = [];
    for (let cp = 0; cp <= 0x9f; cp++) {
      const v = `a${String.fromCharCode(cp)}b`;
      const zName = clientInputSchema.safeParse({ name: v, email: null, phone: null, addressLine1: null, addressLine2: null, postalCode: null, city: null });
      // Ce que la base reçoit, c'est la valeur après le schéma (tabulation → espace).
      const dbName = cp === 0 ? false : await ok(as(A, (tx) => tx.insert(clients).values({ organizationId: A.orgId, name: zName.success ? zName.data.name : v, createdBy: A.adminId })));
      if (zName.success !== dbName) mismatches.push(`nom ${cp}`);
      const zNote = quoteDraftInputSchema.safeParse(draftOf(null, [], { note: v }));
      const dbNote = cp === 0 ? false : await ok(as(A, (tx) => tx.update(quotes).set({ note: zNote.success ? zNote.data.note : v }).where(eq(quotes.id, draftId))));
      if (zNote.success !== dbNote) mismatches.push(`note ${cp}`);
    }
    expect(mismatches).toEqual([]);
  });
});

describe("brouillon", () => {
  it("totaux calculés avec les taux du jour (TVA par taux)", async () => {
    const id = await newDraft(A, draftOf(null, [line(null, 2_000), line(null, 3_000, { label: "Pose", unit: "HEURE", unitPriceCents: 4_500, vatCategory: "INTERMEDIAIRE" })]));
    const q = await as(A, (tx) => getQuote(tx, id, TODAY));
    expect(q).toMatchObject({ status: "BROUILLON", number: null, vatKnown: true, chargesVat: true, totalHtCents: 51_300, totalVatCents: 7_560 + 1_350, totalTtcCents: 60_210 });
    expect(q!.byRate).toEqual([
      { vatBp: 2000, baseCents: 37_800, vatCents: 7_560 },
      { vatBp: 1000, baseCents: 13_500, vatCents: 1_350 },
    ]);
    expect(q!.signBlockers).toEqual(["SANS_CLIENT"]);
  });

  it("enregistrer remplace tout (dernier enregistrement gagnant) ; suppression d'un brouillon permise", async () => {
    const id = await newDraft(A, draftOf(null, [line(null, 1_000)]));
    expect(await as(A, (tx) => saveDraft(tx, id, draftOf(null, [line(null, 5_000)], { note: "Accès par le portail" })))).toBe("OK");
    const q = await as(A, (tx) => getQuote(tx, id, TODAY));
    expect(q!.lines.map((l) => l.qtyMilli)).toEqual([5_000]);
    expect(q!.note).toBe("Accès par le portail");
    expect(await as(A, (tx) => deleteDraft(tx, id))).toBe("OK");
    expect(await as(A, (tx) => getQuote(tx, id, TODAY))).toBeNull();
  });

  it("refuse un total qui ne pourrait jamais être signé", async () => {
    const huge = Array.from({ length: 200 }, () => line(null, 1_000_000_000, { unitPriceCents: 100_000_000 }));
    expect(await as(A, (tx) => createDraft(tx, draftOf(null, huge), A.adminId))).toEqual({ error: "TOTAL_TROP_GRAND" });
  });

  it("taux non confirmés : TVA inconnue, signature bloquée", async () => {
    const o = await prepareOrg("SansTaux", { taxes: null });
    const id = await newDraft(o, draftOf(await newClient(o), [line(null, 1_000)]));
    const q = await as(o, (tx) => getQuote(tx, id, TODAY));
    expect(q).toMatchObject({ vatKnown: false, totalVatCents: 0, totalTtcCents: 18_900 });
    expect(q!.lines[0]!.vatBp).toBeNull();
    expect(q!.signBlockers).toEqual(["TAUX_A_CONFIRMER"]);
    expect(await sign(o, id)).toEqual({ error: "TAUX_A_CONFIRMER" });
  });
});

describe("signature et tampon (niveau 3)", () => {
  it("numéro, taux, totaux, identités et PDF figés ; empreinte des octets conservés au journal", async () => {
    const o = await prepareOrg("Signe");
    const id = await newDraft(o, draftOf(await newClient(o), [line(null, 2_000)], { depositBp: 3000 }));
    const r = await sign(o, id);
    expect(r).toMatchObject({ number: "D-2026-0001" });
    const q = await as(o, (tx) => getQuote(tx, id, TODAY));
    expect(q).toMatchObject({ status: "SIGNE", displayState: "EN_ATTENTE", number: "D-2026-0001", validUntil: "2027-01-12", totalHtCents: 37_800, totalVatCents: 7_560, totalTtcCents: 45_360, depositCents: 13_608, hasPdf: true, signBlockers: [] });
    expect(q!.lines[0]).toMatchObject({ vatBp: 2000, lineTotalCents: 37_800 });
    const pdf = await as(o, (tx) => getQuotePdf(tx, id));
    expect(new TextDecoder().decode(pdf!.pdf)).toContain("D-2026-0001 45360 64");
    const hash = createHash("sha256").update(pdf!.pdf).digest("hex");
    expect(pdf!.sha256).toBe(hash);
    const logs = await as(o, (tx) => tx.select().from(auditLogs).where(eq(auditLogs.entityId, id)));
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ action: "QUOTE_SIGNED", userId: o.adminId, sha256: hash });
    const [row] = await as(o, (tx) => tx.select().from(quotes).where(eq(quotes.id, id)));
    expect(row!.companySnapshot).toMatchObject({ legalName: "PLOMBERIE Signe", isIndividual: true, siret: "73282932000074", freeQuote: true });
    expect(row!.clientSnapshot).toMatchObject({ name: "Mme Payet" });
  });

  it("la fiche client modifiée après signature ne change pas le devis signé", async () => {
    const o = await prepareOrg("Fige");
    const clientId = await newClient(o, "Ancien nom");
    const id = await newDraft(o, draftOf(clientId, [line(null, 1_000)]));
    await sign(o, id);
    await as(o, (tx) => tx.update(clients).set({ name: "Nouveau nom" }).where(eq(clients.id, clientId)));
    expect((await as(o, (tx) => listQuotes(tx, TODAY))).find((x) => x.id === id)?.clientName).toBe("Ancien nom");
    expect((await as(o, (tx) => getQuote(tx, id, TODAY)))?.client).toMatchObject({ id: clientId, name: "Ancien nom", city: "Saint-Pierre" });
  });

  it("entreprise sans TVA : aucune TVA, TTC = HT", async () => {
    const o = await prepareOrg("Franchise", { taxes: "NO" });
    const id = await signedQuote(o, [line(null, 2_000)]);
    const q = await as(o, (tx) => getQuote(tx, id, TODAY));
    expect(q).toMatchObject({ chargesVat: false, totalVatCents: 0, totalTtcCents: 37_800, byRate: [] });
  });

  it("chaque blocage, un par un", async () => {
    const noSig = await prepareOrg("SansSignature", { signature: false });
    const noId = await prepareOrg("SansIdentite", { identity: false });
    const id1 = await newDraft(noSig, draftOf(await newClient(noSig), [line(null, 1_000)]));
    expect(await sign(noSig, id1)).toEqual({ error: "SIGNATURE_MANQUANTE" });
    const id2 = await newDraft(noId, draftOf(await newClient(noId), [line(null, 1_000)]));
    expect(await sign(noId, id2)).toEqual({ error: "IDENTITE_MANQUANTE" });
    const id3 = await newDraft(A, draftOf(await newClient(A), []));
    expect(await sign(A, id3)).toEqual({ error: "SANS_LIGNE" });
    const id4 = await newDraft(A, draftOf(null, [line(null, 1_000)]));
    expect(await sign(A, id4)).toEqual({ error: "SANS_CLIENT" });
    expect(await withOrgContext(app.db, asAdmin(noSig), (tx) => tx.select().from(quoteCounters))).toHaveLength(0);
  });

  it("un devis signé ne se signe pas deux fois ; deux signatures simultanées du même devis : une seule passe", async () => {
    const o = await prepareOrg("Double");
    const id = await newDraft(o, draftOf(await newClient(o), [line(null, 1_000)]));
    const results = await Promise.all([sign(o, id), sign(o, id), sign(o, id)]);
    expect(results.filter((r) => "number" in r)).toHaveLength(1);
    expect(results.filter((r) => "error" in r && r.error === "PAS_UN_BROUILLON")).toHaveLength(2);
    expect(await withOrgContext(app.db, asAdmin(o), (tx) => tx.select().from(quoteDocuments))).toHaveLength(1);
  });

  it("devis signés en même temps : numéros 0001 à 0005 sans doublon ; nouvelle année = nouveau compteur", async () => {
    const o = await prepareOrg("Numeros");
    const clientId = await newClient(o);
    const ids = await Promise.all(Array.from({ length: 5 }, () => newDraft(o, draftOf(clientId, [line(null, 1_000)]))));
    const results = await Promise.all(ids.map((id) => sign(o, id)));
    expect(results.map((r) => ("number" in r ? r.number : r.error)).sort()).toEqual(["D-2026-0001", "D-2026-0002", "D-2026-0003", "D-2026-0004", "D-2026-0005"]);
    const next = await newDraft(o, draftOf(clientId, [line(null, 1_000)]));
    // 31/12 à 23 h 30 UTC = 1er janvier à Paris.
    expect(await sign(o, next, new Date("2026-12-31T23:30:00Z"))).toMatchObject({ number: "D-2027-0001" });
  });
});

describe("devis signé figé, même pour le propriétaire de la base", () => {
  let id: string;
  beforeAll(async () => {
    id = await signedQuote(A, [line(null, 1_000)]);
  });
  it("ni prix, ni ligne, ni total, ni client modifiables ; aucune suppression", async () => {
    await expect(owner.db.update(quoteLines).set({ unitPriceCents: 1 }).where(eq(quoteLines.quoteId, id))).rejects.toThrow();
    await expect(owner.db.update(quoteLines).set({ vatBp: 0, lineTotalCents: 0 }).where(eq(quoteLines.quoteId, id))).rejects.toThrow();
    await expect(owner.db.delete(quoteLines).where(eq(quoteLines.quoteId, id))).rejects.toThrow();
    await expect(owner.db.insert(quoteLines).values({ organizationId: A.orgId, quoteId: id, position: 9, label: "ajout", unit: "PIECE", qtyMilli: 1_000, unitPriceCents: 1, vatCategory: "NORMAL" })).rejects.toThrow();
    await expect(owner.db.update(quotes).set({ totalHtCents: 1, totalTtcCents: 1, totalVatCents: 0 }).where(eq(quotes.id, id))).rejects.toThrow();
    await expect(owner.db.update(quotes).set({ note: "modifiée" }).where(eq(quotes.id, id))).rejects.toThrow();
    await expect(owner.db.delete(quotes).where(eq(quotes.id, id))).rejects.toThrow();
    expect(await as(A, (tx) => saveDraft(tx, id, draftOf(null, [])))).toBe("PAS_UN_BROUILLON");
    expect(await as(A, (tx) => deleteDraft(tx, id))).toBe("PAS_UN_BROUILLON");
  });
  it("transitions interdites refusées par la base", async () => {
    await expect(owner.db.update(quotes).set({ status: "BROUILLON" }).where(eq(quotes.id, id))).rejects.toThrow();
    await expect(owner.db.update(quotes).set({ status: "ANNULE", cancelledAt: new Date(), acceptedAt: new Date() }).where(eq(quotes.id, id))).rejects.toThrow();
  });
  it("PDF, journal et totaux par taux en ajout seulement (y compris TRUNCATE)", async () => {
    await expect(owner.db.update(quoteDocuments).set({ sha256: "0".repeat(64) }).where(eq(quoteDocuments.quoteId, id))).rejects.toThrow();
    await expect(owner.db.delete(quoteDocuments).where(eq(quoteDocuments.quoteId, id))).rejects.toThrow();
    await expect(owner.db.update(auditLogs).set({ sha256: null }).where(eq(auditLogs.entityId, id))).rejects.toThrow();
    await expect(owner.db.delete(auditLogs).where(eq(auditLogs.entityId, id))).rejects.toThrow();
    await expect(owner.db.update(quoteVatTotals).set({ vatCents: 0 }).where(eq(quoteVatTotals.quoteId, id))).rejects.toThrow();
    for (const t of ["audit_logs", "quote_documents", "quotes", "quote_lines"]) await expect(owner.db.execute(sql.raw(`truncate ${t} cascade`))).rejects.toThrow();
  });
  it("un brouillon ne porte ni année, ni rang, ni validité, ni signataire", async () => {
    const d = await newDraft(A, draftOf(null, []));
    await expect(owner.db.update(quotes).set({ year: 2026, seq: 99 }).where(eq(quotes.id, d))).rejects.toThrow();
    await expect(owner.db.update(quotes).set({ validUntil: "2027-01-01" }).where(eq(quotes.id, d))).rejects.toThrow();
  });
  it("signer par SQL hors du dirigeant connecté (tâche de fond, propriétaire) : refusé par la base", async () => {
    const d = await newDraft(A, draftOf(null, []));
    const asSystem: OrgContext = { orgId: A.orgId, role: "SYSTEM" };
    const err = (p: Promise<unknown>) => p.then(() => "ok", (e: unknown) => String((e as { cause?: unknown }).cause ?? e));
    expect(await err(withOrgContext(app.db, asSystem, (tx) => tx.update(quotes).set({ status: "SIGNE" }).where(eq(quotes.id, d))))).toMatch(/seul le dirigeant/);
    expect(await err(owner.db.update(quotes).set({ status: "SIGNE" }).where(eq(quotes.id, d)))).toMatch(/seul le dirigeant/);
  });
  it("compteur jamais en arrière", async () => {
    await expect(owner.db.update(quoteCounters).set({ lastSeq: 0 }).where(eq(quoteCounters.organizationId, A.orgId))).rejects.toThrow();
    await expect(owner.db.delete(quoteCounters).where(eq(quoteCounters.organizationId, A.orgId))).rejects.toThrow();
  });
});

describe("accord du client et stock", () => {
  it("réserve le stock ; un article sur deux lignes = une réservation ; au-delà du stock → à commander ; prestation ignorée", async () => {
    const o = await prepareOrg("Accord");
    const rad = await newItem(o, item("Radiateur"), 5_000);
    const rob = await newItem(o, item("Robinet", { unitPriceCents: 2_500 }), 1_000);
    const pose = await newItem(o, item("Pose", { kind: "PRESTATION", unit: "HEURE", unitPriceCents: 4_500 }));
    const id = await signedQuote(o, [line(rad, 1_000), line(rob, 4_000, { label: "Robinet" }), line(rad, 1_000), line(pose, 2_500, { unit: "HEURE", label: "Pose" }), line(null, 1_000, { label: "Libre" })]);
    const r = await as(o, (tx) => acceptQuote(tx, id));
    expect(r).toMatchObject({ alreadyAccepted: false });
    if ("error" in r) throw new Error(r.error);
    expect(r.reserved.sort((a, b) => a.label.localeCompare(b.label))).toEqual([
      { label: "Radiateur", unit: "PIECE", qtyMilli: 2_000 },
      { label: "Robinet", unit: "PIECE", qtyMilli: 4_000 },
    ]);
    expect(r.toOrder).toEqual([{ label: "Robinet", unit: "PIECE", missingMilli: 3_000 }]);
    expect(await level(o, rad)).toEqual({ physical: 5_000, reserved: 2_000 });
    expect(await level(o, rob)).toEqual({ physical: 1_000, reserved: 4_000 });
    expect((await as(o, (tx) => getQuote(tx, id, TODAY)))!.status).toBe("ACCEPTE");
    // Idempotent : un second accord ne réserve rien de plus.
    expect(await as(o, (tx) => acceptQuote(tx, id))).toEqual({ alreadyAccepted: true, reserved: [], toOrder: [], folderId: null });
    expect(await level(o, rad)).toEqual({ physical: 5_000, reserved: 2_000 });
  });

  it("annulation : le stock revient exactement à l'état d'avant l'accord", async () => {
    const o = await prepareOrg("Annule");
    const a = await newItem(o, item("A"), 3_000);
    const b = await newItem(o, item("B"), 0);
    const before = [await level(o, a), await level(o, b)];
    const id = await signedQuote(o, [line(a, 2_000, { label: "A" }), line(b, 7_000, { label: "B" })]);
    await as(o, (tx) => acceptQuote(tx, id));
    expect(await as(o, (tx) => cancelQuote(tx, id))).toBe("OK");
    expect([await level(o, a), await level(o, b)]).toEqual(before);
    expect((await as(o, (tx) => getQuote(tx, id, TODAY)))!.status).toBe("ANNULE");
    expect(await as(o, (tx) => cancelQuote(tx, id))).toBe("OK");
    expect([await level(o, a), await level(o, b)]).toEqual(before);
    const actions = (await as(o, (tx) => tx.select({ a: auditLogs.action }).from(auditLogs).where(eq(auditLogs.entityId, id)))).map((x) => x.a).sort();
    expect(actions).toEqual(["QUOTE_ACCEPTED", "QUOTE_CANCELLED", "QUOTE_SIGNED"]);
  });

  it("quantité cumulée hors des bornes du stock : accord refusé en entier, rien de réservé", async () => {
    const o = await prepareOrg("Bornes");
    const itemId = await newItem(o, item("Vis"));
    const id = await signedQuote(o, [line(itemId, 1_000_000_000, { label: "Vis", unitPriceCents: 0 }), line(itemId, 1_000_000_000, { label: "Vis", unitPriceCents: 0 }), line(null, 1_000)]);
    await expect(as(o, (tx) => acceptQuote(tx, id))).rejects.toBeInstanceOf(QuoteStockError);
    expect(await level(o, itemId)).toEqual({ physical: 0, reserved: 0 });
    expect((await as(o, (tx) => getQuote(tx, id, TODAY)))?.status).toBe("SIGNE");
  });

  it("article archivé entre-temps : réservé quand même", async () => {
    const o = await prepareOrg("Archive");
    const a = await newItem(o, item("Ancien"), 1_000);
    const id = await signedQuote(o, [line(a, 1_000, { label: "Ancien" })]);
    await as(o, (tx) => tx.execute(sql`update catalog_items set archived_at = now() where id = ${a}`));
    await as(o, (tx) => acceptQuote(tx, id));
    expect(await level(o, a)).toEqual({ physical: 1_000, reserved: 1_000 });
  });

  it("refus et correction ; transitions impossibles refusées", async () => {
    const o = await prepareOrg("Suites");
    const id1 = await signedQuote(o, [line(null, 1_000)]);
    expect(await as(o, (tx) => refuseQuote(tx, id1))).toBe("OK");
    expect(await as(o, (tx) => acceptQuote(tx, id1))).toEqual({ error: "STATUT_INCOMPATIBLE" });
    expect(await as(o, (tx) => cancelQuote(tx, id1))).toBe("STATUT_INCOMPATIBLE");
    const id2 = await signedQuote(o, [line(null, 3_000, { label: "Ligne à corriger" })]);
    const c = await as(o, (tx) => correctQuote(tx, id2, o.adminId));
    if ("error" in c) throw new Error(c.error);
    const old = await as(o, (tx) => getQuote(tx, id2, TODAY));
    const copy = await as(o, (tx) => getQuote(tx, c.id, TODAY));
    expect(old).toMatchObject({ status: "REMPLACE", replacedByQuoteId: c.id });
    expect(copy).toMatchObject({ status: "BROUILLON", number: null });
    expect(copy!.lines.map((l) => [l.label, l.qtyMilli])).toEqual([["Ligne à corriger", 3_000]]);
    expect(await as(o, (tx) => acceptQuote(tx, id2))).toEqual({ error: "STATUT_INCOMPATIBLE" });
    const draft = await newDraft(o, draftOf(null, []));
    expect(await as(o, (tx) => acceptQuote(tx, draft))).toEqual({ error: "STATUT_INCOMPATIBLE" });
  });

  it("expiré : affiché « expiré », l'accord reste possible (le dirigeant décide)", async () => {
    const o = await prepareOrg("Expire");
    const id = await signedQuote(o, [line(null, 1_000)]);
    expect((await as(o, (tx) => getQuote(tx, id, "2027-01-13")))!.displayState).toBe("EXPIRE");
    expect(await as(o, (tx) => acceptQuote(tx, id))).toMatchObject({ alreadyAccepted: false });
  });
});

describe("accords simultanés", () => {
  it("le même devis accepté 4 fois en parallèle : une seule réservation", async () => {
    const o = await prepareOrg("Parallele");
    const a = await newItem(o, item("A"), 10_000);
    const id = await signedQuote(o, [line(a, 3_000, { label: "A" })]);
    const rs = await Promise.all(Array.from({ length: 4 }, () => as(o, (tx) => acceptQuote(tx, id))));
    expect(rs.filter((r) => "alreadyAccepted" in r && !r.alreadyAccepted)).toHaveLength(1);
    expect(await level(o, a)).toEqual({ physical: 10_000, reserved: 3_000 });
  });

  it("devis [A,B] et [B,A] acceptés en même temps, 15 fois : jamais d'interblocage", async () => {
    const o = await prepareOrg("Croise");
    const a = await newItem(o, item("A"), 0);
    const b = await newItem(o, item("B"), 0);
    for (let i = 0; i < 15; i++) {
      const q1 = await signedQuote(o, [line(a, 1_000, { label: "A" }), line(b, 1_000, { label: "B" })]);
      const q2 = await signedQuote(o, [line(b, 1_000, { label: "B" }), line(a, 1_000, { label: "A" })]);
      const rs = await Promise.all([as(o, (tx) => acceptQuote(tx, q1)), as(o, (tx) => acceptQuote(tx, q2))]);
      expect(rs.every((r) => !("error" in r))).toBe(true);
    }
    expect(await level(o, a)).toEqual({ physical: 0, reserved: 30_000 });
    expect(await level(o, b)).toEqual({ physical: 0, reserved: 30_000 });
  });

  it("l'ordre des verrous suit l'ordre de PostgreSQL pour les UUID", async () => {
    const ids = Array.from({ length: 50 }, () => crypto.randomUUID().toUpperCase());
    const rows = await owner.db.execute<{ id: string }>(sql`select id::text from unnest(${sql.raw(`array[${ids.map((i) => `'${i}'::uuid`).join(",")}]`)}) as t(id) order by id`);
    expect(lockOrder(ids)).toEqual(rows.map((r) => r.id));
  });
});
