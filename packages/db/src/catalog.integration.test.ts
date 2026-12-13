import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyMovement, movementDeltas, STOCK_MOVEMENT_KINDS, type CatalogItemInput, type StockLevel } from "@timbak/shared";
import {
  createCatalogItem,
  getCatalogItem,
  issueStock,
  listCatalog,
  listStockMovements,
  recordStockMovement,
  releaseStock,
  reserveStock,
  setCatalogItemArchived,
  updateCatalogItem,
} from "./catalog.js";
import { withOrgContext, type OrgContext } from "./org-context.js";
import { catalogItems, stockLevels, stockMovements } from "./schema/index.js";
import { appDb, ownerDb, seedOrg, type SeededOrg } from "./test-helpers.js";

const owner = ownerDb();
const app = appDb();
let A: SeededOrg;
let B: SeededOrg;

const asAdmin = (o: SeededOrg): OrgContext => ({ orgId: o.orgId, userId: o.adminId, role: "ADMIN" });
const asField = (o: SeededOrg): OrgContext => ({ orgId: o.orgId, userId: o.fieldId, role: "FIELD" });
const asSystem = (o: SeededOrg): OrgContext => ({ orgId: o.orgId, role: "SYSTEM" });
const article = (label: string, over: Partial<CatalogItemInput> = {}): CatalogItemInput => ({
  kind: "ARTICLE",
  label,
  reference: null,
  unit: "PIECE",
  unitPriceCents: 18_900,
  vatCategory: "NORMAL",
  purchasePriceCents: 12_000,
  ...over,
});

async function newItem(o: SeededOrg, input: CatalogItemInput): Promise<string> {
  const r = await withOrgContext(app.db, asAdmin(o), (tx) => createCatalogItem(tx, input, o.adminId));
  if ("error" in r) throw new Error(r.error);
  return r.id;
}
const move = (o: SeededOrg, itemId: string, kind: (typeof STOCK_MOVEMENT_KINDS)[number], qtyMilli: number, ctx = asAdmin(o)) =>
  withOrgContext(app.db, ctx, (tx) => recordStockMovement(tx, { itemId, kind, qtyMilli }));

beforeAll(async () => {
  A = await seedOrg(owner, "A");
  B = await seedOrg(owner, "B");
});
afterAll(async () => {
  await app.close();
  await owner.close();
});

describe("catalogue : cloisonnement et rôles", () => {
  it("le dirigeant crée, lit, modifie une fiche ; un article démarre à 0", async () => {
    const id = await newItem(A, article("Radiateur 1500 W"));
    const item = await withOrgContext(app.db, asAdmin(A), (tx) => getCatalogItem(tx, id));
    expect(item).toMatchObject({ label: "Radiateur 1500 W", unitPriceCents: 18_900, purchasePriceCents: 12_000, archived: false, hasMovements: false, level: { physicalMilli: 0, reservedMilli: 0 } });
    expect(await withOrgContext(app.db, asAdmin(A), (tx) => updateCatalogItem(tx, id, article("Radiateur 2000 W", { unitPriceCents: 21_000 })))).toBe("OK");
    expect((await withOrgContext(app.db, asAdmin(A), (tx) => getCatalogItem(tx, id)))?.unitPriceCents).toBe(21_000);
  });

  it("une prestation n'a pas de solde", async () => {
    const id = await newItem(A, article("Pose de radiateur", { kind: "PRESTATION", unit: "HEURE", purchasePriceCents: null }));
    expect((await withOrgContext(app.db, asAdmin(A), (tx) => getCatalogItem(tx, id)))?.level).toBeNull();
  });

  it("salarié ne lit rien et ne peut rien écrire, même dans sa propre entreprise", async () => {
    const id = await newItem(A, article("Article vu par personne"));
    await move(A, id, "RECEPTION", 5_000);
    const seen = await withOrgContext(app.db, asField(A), async (tx) => ({
      items: await tx.select().from(catalogItems),
      moves: await tx.select().from(stockMovements),
      levels: await tx.select().from(stockLevels),
    }));
    expect(seen).toEqual({ items: [], moves: [], levels: [] });
    await expect(withOrgContext(app.db, asField(A), (tx) => tx.insert(catalogItems).values({ organizationId: A.orgId, kind: "ARTICLE", label: "x", unit: "PIECE", unitPriceCents: 1, vatCategory: "NORMAL", createdBy: A.fieldId }))).rejects.toThrow();
    await expect(withOrgContext(app.db, asField(A), (tx) => tx.insert(stockMovements).values({ organizationId: A.orgId, itemId: id, kind: "RECEPTION", physicalDeltaMilli: 1_000, reservedDeltaMilli: 0 }))).rejects.toThrow();
  });

  it("orgA ne lit ni n'écrit les fiches, mouvements et soldes de orgB", async () => {
    const idB = await newItem(B, article("Article de B"));
    await move(B, idB, "RECEPTION", 3_000);
    const seen = await withOrgContext(app.db, asAdmin(A), async (tx) => ({
      items: (await tx.select().from(catalogItems)).filter((r) => r.organizationId === B.orgId),
      moves: (await tx.select().from(stockMovements)).filter((r) => r.organizationId === B.orgId),
      levels: (await tx.select().from(stockLevels)).filter((r) => r.organizationId === B.orgId),
      get: await getCatalogItem(tx, idB),
    }));
    expect(seen).toEqual({ items: [], moves: [], levels: [], get: null });
    expect(await move(A, idB, "RECEPTION", 1_000)).toEqual({ error: "INTROUVABLE" });
    expect(await withOrgContext(app.db, asAdmin(A), (tx) => updateCatalogItem(tx, idB, article("Volé")))).toBe("INTROUVABLE");
    await expect(withOrgContext(app.db, asAdmin(A), (tx) => tx.insert(stockMovements).values({ organizationId: B.orgId, itemId: idB, kind: "RECEPTION", physicalDeltaMilli: 1_000, reservedDeltaMilli: 0 }))).rejects.toThrow();
    await expect(withOrgContext(app.db, asAdmin(A), (tx) => tx.insert(stockMovements).values({ organizationId: A.orgId, itemId: idB, kind: "RECEPTION", physicalDeltaMilli: 1_000, reservedDeltaMilli: 0 }))).rejects.toThrow();
    const b = await withOrgContext(app.db, asAdmin(B), (tx) => getCatalogItem(tx, idB));
    expect(b?.level).toEqual({ physicalMilli: 3_000, reservedMilli: 0 });
  });
});

describe("catalogue : verrous de la base", () => {
  it("historique en ajout seulement, même pour le propriétaire", async () => {
    const id = await newItem(A, article("Article immuable"));
    await move(A, id, "RECEPTION", 2_000);
    await expect(owner.db.execute(sql`update stock_movements set physical_delta_milli = 9000 where item_id = ${id}`)).rejects.toThrow();
    await expect(owner.db.execute(sql`delete from stock_movements where item_id = ${id}`)).rejects.toThrow();
    await expect(withOrgContext(app.db, asAdmin(A), (tx) => tx.execute(sql`delete from stock_movements where item_id = ${id}`))).rejects.toThrow();
    await expect(withOrgContext(app.db, asAdmin(A), (tx) => tx.execute(sql`delete from catalog_items where id = ${id}`))).rejects.toThrow();
  });

  it("l'API ne peut pas écrire un solde directement", async () => {
    const id = await newItem(A, article("Solde protégé"));
    await move(A, id, "RECEPTION", 2_000);
    await expect(withOrgContext(app.db, asAdmin(A), (tx) => tx.execute(sql`update stock_levels set physical_milli = 999000 where item_id = ${id}`))).rejects.toThrow();
    await expect(withOrgContext(app.db, asAdmin(A), (tx) => tx.execute(sql`insert into stock_levels (organization_id, item_id, physical_milli) values (${A.orgId}, ${id}, 5)`))).rejects.toThrow();
  });

  it("signes interdits et réservé négatif refusés par la base", async () => {
    const id = await newItem(A, article("Article contrôlé"));
    const ins = (kind: "RECEPTION" | "LIBERATION", p: number, r: number) =>
      withOrgContext(app.db, asAdmin(A), (tx) => tx.insert(stockMovements).values({ organizationId: A.orgId, itemId: id, kind, physicalDeltaMilli: p, reservedDeltaMilli: r }));
    await expect(ins("RECEPTION", -1_000, 0)).rejects.toThrow();
    await expect(ins("RECEPTION", 1_000, 1_000)).rejects.toThrow();
    await expect(ins("LIBERATION", 0, -1_000)).rejects.toThrow(); // réservé passerait à −1
    await expect(ins("RECEPTION", 1_500, 0)).rejects.toThrow(); // unité entière (pièce)
  });

  it("mouvement sur une prestation refusé", async () => {
    const id = await newItem(A, article("Forfait déplacement", { kind: "PRESTATION", unit: "FORFAIT" }));
    expect(await move(A, id, "RECEPTION", 1_000)).toEqual({ error: "PAS_UN_ARTICLE" });
    await expect(withOrgContext(app.db, asAdmin(A), (tx) => tx.insert(stockMovements).values({ organizationId: A.orgId, itemId: id, kind: "RECEPTION", physicalDeltaMilli: 1_000, reservedDeltaMilli: 0 }))).rejects.toThrow();
  });

  it("nom en double refusé ; permis si l'ancien est archivé ; restauration en double refusée", async () => {
    const id = await newItem(A, article("Sac de colle C2"));
    expect(await withOrgContext(app.db, asAdmin(A), (tx) => createCatalogItem(tx, article("sac de colle c2"), A.adminId))).toEqual({ error: "NOM_EN_DOUBLE" });
    expect(await withOrgContext(app.db, asAdmin(A), (tx) => setCatalogItemArchived(tx, id, true))).toBe("OK");
    const id2 = await newItem(A, article("Sac de colle C2"));
    expect(id2).not.toBe(id);
    expect(await withOrgContext(app.db, asAdmin(A), (tx) => setCatalogItemArchived(tx, id, false))).toBe("NOM_EN_DOUBLE");
    const archived = await withOrgContext(app.db, asAdmin(A), (tx) => listCatalog(tx, { archived: true }));
    expect(archived.map((r) => r.id)).toContain(id);
    const active = await withOrgContext(app.db, asAdmin(A), (tx) => listCatalog(tx, { archived: false }));
    expect(active.map((r) => r.id)).not.toContain(id);
  });

  it("type et unité figés après un mouvement", async () => {
    const id = await newItem(A, article("Article figé"));
    expect(await withOrgContext(app.db, asAdmin(A), (tx) => updateCatalogItem(tx, id, article("Article figé", { unit: "M2" })))).toBe("OK");
    await move(A, id, "RECEPTION", 1_500);
    expect(await withOrgContext(app.db, asAdmin(A), (tx) => updateCatalogItem(tx, id, article("Article figé", { unit: "PIECE" })))).toBe("TYPE_FIGE");
    expect(await withOrgContext(app.db, asAdmin(A), (tx) => updateCatalogItem(tx, id, article("Article figé", { unit: "M2", kind: "PRESTATION" })))).toBe("TYPE_FIGE");
    expect(await withOrgContext(app.db, asAdmin(A), (tx) => updateCatalogItem(tx, id, article("Article figé renommé", { unit: "M2" })))).toBe("OK");
    await expect(owner.db.execute(sql`update catalog_items set unit = 'PIECE' where id = ${id}`)).rejects.toThrow();
  });
});

describe("stock : écriture des mouvements", () => {
  it("réception, recompte, réservation, libération, sorties", async () => {
    const id = await newItem(A, article("Radiateur parcours"));
    expect(await move(A, id, "RECEPTION", 10_000)).toMatchObject({ level: { physicalMilli: 10_000, reservedMilli: 0 } });
    expect(await move(A, id, "RECOMPTE", 8_000)).toMatchObject({ level: { physicalMilli: 8_000, reservedMilli: 0 } });
    const src = { kind: "DEVIS" as const, id: crypto.randomUUID() };
    expect(await withOrgContext(app.db, asSystem(A), (tx) => reserveStock(tx, { itemId: id, qtyMilli: 11_000, source: src }))).toMatchObject({ level: { physicalMilli: 8_000, reservedMilli: 11_000 } });
    expect(await withOrgContext(app.db, asSystem(A), (tx) => releaseStock(tx, { itemId: id, qtyMilli: 12_000, source: src }))).toEqual({ error: "LIBERATION_TROP_GRANDE" });
    expect(await withOrgContext(app.db, asSystem(A), (tx) => releaseStock(tx, { itemId: id, qtyMilli: 1_000, source: src }))).toMatchObject({ level: { reservedMilli: 10_000 } });
    expect(await withOrgContext(app.db, asSystem(A), (tx) => issueStock(tx, { itemId: id, qtyMilli: 3_000, fromReservation: true, source: { kind: "FACTURE", id: crypto.randomUUID() } }))).toMatchObject({ level: { physicalMilli: 5_000, reservedMilli: 7_000 } });
    expect(await withOrgContext(app.db, asSystem(A), (tx) => issueStock(tx, { itemId: id, qtyMilli: 9_000, fromReservation: false, source: { kind: "FACTURE", id: crypto.randomUUID() } }))).toMatchObject({ level: { physicalMilli: -4_000, reservedMilli: 7_000 } });
    const history = await withOrgContext(app.db, asAdmin(A), (tx) => listStockMovements(tx, id, 20));
    expect(history.map((h) => h.kind)).toEqual(["SORTIE_DIRECTE", "SORTIE_RESERVEE", "LIBERATION", "RESERVATION", "RECOMPTE", "RECEPTION"]);
    expect(history.at(-1)).toMatchObject({ userName: "Dirigeant A", physicalDeltaMilli: 10_000 });
    expect(history[0]?.userName).toBeNull(); // tâche de fond
  });

  it("quantité invalide pour l'unité refusée sans écrire", async () => {
    const id = await newItem(A, article("Pièce entière"));
    expect(await move(A, id, "RECEPTION", 1_500)).toEqual({ error: "UNITE_ENTIERE" });
    expect(await move(A, id, "RECEPTION", 0)).toEqual({ error: "QUANTITE_INVALIDE" });
    expect(await withOrgContext(app.db, asAdmin(A), (tx) => listStockMovements(tx, id, 20))).toEqual([]);
  });

  it("concurrence : deux réservations simultanées sont toutes les deux comptées", async () => {
    const id = await newItem(A, article("Article disputé"));
    await move(A, id, "RECEPTION", 10_000);
    const res = await Promise.all([1, 2, 3, 4].map(() => withOrgContext(app.db, asSystem(A), (tx) => reserveStock(tx, { itemId: id, qtyMilli: 5_000, source: { kind: "DEVIS", id: crypto.randomUUID() } }))));
    expect(res.every((r) => "level" in r)).toBe(true);
    expect((await withOrgContext(app.db, asAdmin(A), (tx) => getCatalogItem(tx, id)))?.level).toEqual({ physicalMilli: 10_000, reservedMilli: 20_000 });
  });

  it("recompte après réception concurrente : l'écart est calculé sur le solde verrouillé", async () => {
    const id = await newItem(A, article("Article recompté"));
    await move(A, id, "RECEPTION", 10_000);
    await Promise.all([move(A, id, "RECEPTION", 5_000), move(A, id, "RECOMPTE", 7_000)]);
    const level = (await withOrgContext(app.db, asAdmin(A), (tx) => getCatalogItem(tx, id)))?.level;
    // Selon l'ordre : recompte puis réception → 12 ; réception puis recompte → 7. Jamais un mélange.
    expect([7_000, 12_000]).toContain(level?.physicalMilli);
  });

  it("cohérence : solde = somme de l'historique = calcul pur, après 120 mouvements aléatoires", async () => {
    const id = await newItem(A, article("Article aléatoire", { unit: "KG" }));
    let expected: StockLevel = { physicalMilli: 0, reservedMilli: 0 };
    let seed = 42;
    const rand = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31), seed % n);
    for (let i = 0; i < 120; i++) {
      const kind = STOCK_MOVEMENT_KINDS[rand(STOCK_MOVEMENT_KINDS.length)]!;
      const qty = rand(20_000) + (kind === "RECOMPTE" ? 0 : 1);
      const d = movementDeltas(kind, qty, expected);
      const r = await withOrgContext(app.db, asSystem(A), (tx) => recordStockMovement(tx, { itemId: id, kind, qtyMilli: qty }));
      if ("error" in d) {
        expect(r).toEqual({ error: d.error });
      } else {
        expected = applyMovement(expected, d);
        expect(r).toMatchObject({ level: expected });
      }
    }
    const [sum] = await owner.db.execute<{ p: string; r: string }>(sql`select coalesce(sum(physical_delta_milli),0)::text p, coalesce(sum(reserved_delta_milli),0)::text r from stock_movements where item_id = ${id}`);
    expect({ physicalMilli: Number(sum?.p), reservedMilli: Number(sum?.r) }).toEqual(expected);
    expect((await withOrgContext(app.db, asAdmin(A), (tx) => getCatalogItem(tx, id)))?.level).toEqual(expected);
  });
});
