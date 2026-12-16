import { and, asc, desc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import {
  isWholeForUnit,
  movementDeltas,
  type CatalogItemInput,
  type CatalogKind,
  type MovementError,
  type StockLevel,
  type StockMovementKind,
  type StockUnit,
  type VatCategory,
} from "@timbak/shared";
import type { Tx } from "./org-context.js";
import { catalogItems, stockLevels, stockMovements, users } from "./schema/index.js";

/**
 * Catalogue et stock (T2.1, ADR-025). Toujours appelé dans `withOrgContext` : la RLS limite à l'entreprise et au
 * dirigeant (ou à une tâche de fond). La règle de chaque mouvement vient de `@timbak/shared` ; la base n'en vérifie
 * que les signes et tient le solde par déclencheur.
 */
export interface CatalogRow {
  id: string;
  kind: CatalogKind;
  label: string;
  reference: string | null;
  unit: StockUnit;
  unitPriceCents: number;
  vatCategory: VatCategory;
  purchasePriceCents: number | null;
  archived: boolean;
  hasMovements: boolean;
  onRequestLink: boolean;
  restockDays: number | null;
  durationMinutes: number | null;
  /** `null` pour une prestation. */
  level: StockLevel | null;
}

/** Plafond de fiches actives par entreprise (MAX_CATALOG_ITEMS de @timbak/shared) : refusé avec un message, jamais coupé en silence. */
const MAX_ITEMS = 500;

async function catalogFull(tx: Tx): Promise<boolean> {
  const [r] = await tx.select({ n: sql<number>`count(*)::int` }).from(catalogItems).where(isNull(catalogItems.archivedAt));
  return (r?.n ?? 0) >= MAX_ITEMS;
}
const UNIQUE_VIOLATION = "23505";

function isUniqueViolation(e: unknown): boolean {
  let cur: unknown = e;
  for (let i = 0; i < 4 && cur && typeof cur === "object"; i++) {
    if ((cur as { code?: unknown }).code === UNIQUE_VIOLATION) return true;
    cur = (cur as { cause?: unknown }).cause;
  }
  return false;
}

const hasMovementsSql = sql<boolean>`exists (select 1 from ${stockMovements} m where m.organization_id = catalog_items.organization_id and m.item_id = catalog_items.id)`;

function selectRows(tx: Tx) {
  return tx
    .select({
      id: catalogItems.id,
      kind: catalogItems.kind,
      label: catalogItems.label,
      reference: catalogItems.reference,
      unit: catalogItems.unit,
      unitPriceCents: catalogItems.unitPriceCents,
      vatCategory: catalogItems.vatCategory,
      purchasePriceCents: catalogItems.purchasePriceCents,
      archivedAt: catalogItems.archivedAt,
      onRequestLink: catalogItems.onRequestLink,
      restockDays: catalogItems.restockDays,
      durationMinutes: catalogItems.durationMinutes,
      hasMovements: hasMovementsSql,
      physicalMilli: stockLevels.physicalMilli,
      reservedMilli: stockLevels.reservedMilli,
    })
    .from(catalogItems)
    .leftJoin(stockLevels, and(eq(stockLevels.organizationId, catalogItems.organizationId), eq(stockLevels.itemId, catalogItems.id)));
}
type RawRow = Awaited<ReturnType<ReturnType<typeof selectRows>["execute"]>>[number];

function toRow(r: RawRow): CatalogRow {
  return {
    id: r.id,
    kind: r.kind,
    label: r.label,
    reference: r.reference,
    unit: r.unit,
    unitPriceCents: r.unitPriceCents,
    vatCategory: r.vatCategory as VatCategory,
    purchasePriceCents: r.purchasePriceCents,
    archived: r.archivedAt !== null,
    hasMovements: Boolean(r.hasMovements),
    onRequestLink: r.onRequestLink,
    restockDays: r.restockDays,
    durationMinutes: r.durationMinutes,
    level: r.kind === "ARTICLE" ? { physicalMilli: Number(r.physicalMilli ?? 0), reservedMilli: Number(r.reservedMilli ?? 0) } : null,
  };
}

export async function listCatalog(tx: Tx, opts: { archived: boolean }): Promise<CatalogRow[]> {
  const rows = await selectRows(tx)
    .where(opts.archived ? isNotNull(catalogItems.archivedAt) : isNull(catalogItems.archivedAt))
    .orderBy(asc(sql`lower(${catalogItems.label})`), asc(catalogItems.id))
    .limit(MAX_ITEMS);
  return rows.map(toRow);
}

export async function getCatalogItem(tx: Tx, id: string): Promise<CatalogRow | null> {
  const [r] = await selectRows(tx).where(eq(catalogItems.id, id)).limit(1);
  return r ? toRow(r) : null;
}

async function labelTaken(tx: Tx, label: string, exceptId: string | null): Promise<boolean> {
  const rows = await tx
    .select({ id: catalogItems.id })
    .from(catalogItems)
    .where(and(isNull(catalogItems.archivedAt), sql`lower(${catalogItems.label}) = lower(${label})`, exceptId ? sql`${catalogItems.id} <> ${exceptId}` : undefined))
    .limit(1);
  return rows.length > 0;
}

/** Les écritures susceptibles de heurter l'unicité du nom passent par un point de reprise : l'erreur ne casse pas la transaction. */
async function guardedUnique<T>(tx: Tx, fn: (sp: Tx) => Promise<T>): Promise<T | "NOM_EN_DOUBLE"> {
  try {
    return await tx.transaction(fn);
  } catch (e) {
    if (isUniqueViolation(e)) return "NOM_EN_DOUBLE";
    throw e;
  }
}

export async function createCatalogItem(tx: Tx, input: CatalogItemInput, userId: string): Promise<{ id: string } | { error: "NOM_EN_DOUBLE" | "CATALOGUE_PLEIN" }> {
  // Verrou de l'entreprise : deux créations simultanées ne dépassent pas le plafond ensemble.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('catalog:' || current_setting('app.org_id', true)))`);
  if (await catalogFull(tx)) return { error: "CATALOGUE_PLEIN" };
  if (await labelTaken(tx, input.label, null)) return { error: "NOM_EN_DOUBLE" };
  const orgId = sql<string>`nullif(current_setting('app.org_id', true), '')::uuid`;
  const r = await guardedUnique(tx, async (sp) => {
    const [row] = await sp
      .insert(catalogItems)
      .values({ ...input, organizationId: orgId, createdBy: userId })
      .returning({ id: catalogItems.id });
    if (!row) throw new Error("createCatalogItem : fiche non créée");
    return row;
  });
  return r === "NOM_EN_DOUBLE" ? { error: r } : r;
}

export async function updateCatalogItem(tx: Tx, id: string, input: CatalogItemInput): Promise<"OK" | "INTROUVABLE" | "NOM_EN_DOUBLE" | "TYPE_FIGE"> {
  const [cur] = await tx
    .select({ kind: catalogItems.kind, unit: catalogItems.unit, archivedAt: catalogItems.archivedAt })
    .from(catalogItems)
    .where(eq(catalogItems.id, id))
    .for("update");
  if (!cur) return "INTROUVABLE";
  // Lu après le verrou, dans une requête à part : voit un premier mouvement validé pendant l'attente.
  const [mv] = await tx.select({ x: sql<number>`1` }).from(stockMovements).where(eq(stockMovements.itemId, id)).limit(1);
  if (mv && (cur.kind !== input.kind || cur.unit !== input.unit)) return "TYPE_FIGE";
  if (cur.archivedAt === null && (await labelTaken(tx, input.label, id))) return "NOM_EN_DOUBLE";
  const r = await guardedUnique(tx, (sp) => sp.update(catalogItems).set({ ...input, updatedAt: sql`now()` }).where(eq(catalogItems.id, id)));
  return r === "NOM_EN_DOUBLE" ? r : "OK";
}

export async function setCatalogItemArchived(tx: Tx, id: string, archived: boolean): Promise<"OK" | "INTROUVABLE" | "NOM_EN_DOUBLE" | "CATALOGUE_PLEIN"> {
  if (!archived) await tx.execute(sql`select pg_advisory_xact_lock(hashtext('catalog:' || current_setting('app.org_id', true)))`);
  const [cur] = await tx.select({ label: catalogItems.label, archivedAt: catalogItems.archivedAt }).from(catalogItems).where(eq(catalogItems.id, id)).for("update");
  if (!cur) return "INTROUVABLE";
  if ((cur.archivedAt !== null) === archived) return "OK";
  if (!archived && (await catalogFull(tx))) return "CATALOGUE_PLEIN";
  if (!archived && (await labelTaken(tx, cur.label, id))) return "NOM_EN_DOUBLE";
  const r = await guardedUnique(tx, (sp) =>
    sp
      .update(catalogItems)
      .set({ archivedAt: archived ? sql`now()` : null, updatedAt: sql`now()` })
      .where(eq(catalogItems.id, id)),
  );
  return r === "NOM_EN_DOUBLE" ? r : "OK";
}

/** Articles actifs comptés en stock dont le nom contient `query` (sans casse), 10 au plus. Lecture seule (get_sellable_stock). */
export async function searchStockArticles(tx: Tx, query: string): Promise<CatalogRow[]> {
  const pattern = `%${query.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const rows = await selectRows(tx)
    .where(and(isNull(catalogItems.archivedAt), eq(catalogItems.kind, "ARTICLE"), sql`lower(${catalogItems.label}) like ${pattern}`))
    .orderBy(asc(sql`lower(${catalogItems.label})`))
    .limit(10);
  return rows.map(toRow);
}

export type StockSource = { kind: "DEVIS" | "FACTURE"; id: string };
export type RecordMovementError = MovementError | "INTROUVABLE" | "PAS_UN_ARTICLE" | "UNITE_ENTIERE";

/**
 * Enregistre un mouvement. La fiche est verrouillée pendant la transaction : deux mouvements simultanés sur le même
 * article passent l'un après l'autre, et l'écart d'un recompte est calculé sur le solde à jour. Verrou « sans clé » :
 * il ne bloque pas les lignes de devis ou de facture qui référencent l'article (pas d'interblocage, T2.3).
 */
export async function recordStockMovement(
  tx: Tx,
  m: { itemId: string; kind: StockMovementKind; qtyMilli: number; note?: string | null; source?: StockSource },
): Promise<{ level: StockLevel; movementId: string } | { error: RecordMovementError }> {
  const [item] = await tx.select({ kind: catalogItems.kind, unit: catalogItems.unit }).from(catalogItems).where(eq(catalogItems.id, m.itemId)).for("no key update");
  if (!item) return { error: "INTROUVABLE" };
  if (item.kind !== "ARTICLE") return { error: "PAS_UN_ARTICLE" };
  if (Number.isSafeInteger(m.qtyMilli) && m.qtyMilli !== 0 && !isWholeForUnit(m.qtyMilli, item.unit)) return { error: "UNITE_ENTIERE" };
  const [lv] = await tx.select({ p: stockLevels.physicalMilli, r: stockLevels.reservedMilli }).from(stockLevels).where(eq(stockLevels.itemId, m.itemId));
  const level: StockLevel = { physicalMilli: Number(lv?.p ?? 0), reservedMilli: Number(lv?.r ?? 0) };
  const d = movementDeltas(m.kind, m.qtyMilli, level);
  if ("error" in d) return { error: d.error };
  const [row] = await tx
    .insert(stockMovements)
    .values({
      organizationId: sql`nullif(current_setting('app.org_id', true), '')::uuid`,
      itemId: m.itemId,
      kind: m.kind,
      physicalDeltaMilli: d.physicalDelta,
      reservedDeltaMilli: d.reservedDelta,
      note: m.note ? m.note : null,
      sourceKind: m.source?.kind ?? null,
      sourceId: m.source?.id ?? null,
      userId: sql`nullif(current_setting('app.user_id', true), '')::uuid`,
    })
    .returning({ id: stockMovements.id });
  const [after] = await tx.select({ p: stockLevels.physicalMilli, r: stockLevels.reservedMilli }).from(stockLevels).where(eq(stockLevels.itemId, m.itemId));
  if (!row || !after) throw new Error("recordStockMovement : mouvement non enregistré");
  return { level: { physicalMilli: Number(after.p), reservedMilli: Number(after.r) }, movementId: row.id };
}

/** Réservation à la signature d'un devis (T2.2). Permise au-delà du stock (choix de Nicolas, 13/12). */
export const reserveStock = (tx: Tx, a: { itemId: string; qtyMilli: number; source: StockSource }) => recordStockMovement(tx, { ...a, kind: "RESERVATION" });
/** Libération d'une réservation (devis annulé ou expiré, T2.2). Jamais plus que réservé. */
export const releaseStock = (tx: Tx, a: { itemId: string; qtyMilli: number; source: StockSource }) => recordStockMovement(tx, { ...a, kind: "LIBERATION" });
/** Sortie à la facturation (T2.3) : d'une réservation, ou directe (vente sans devis). */
export const issueStock = (tx: Tx, a: { itemId: string; qtyMilli: number; fromReservation: boolean; source: StockSource }) =>
  recordStockMovement(tx, { itemId: a.itemId, qtyMilli: a.qtyMilli, source: a.source, kind: a.fromReservation ? "SORTIE_RESERVEE" : "SORTIE_DIRECTE" });

export interface StockMovementRow {
  id: string;
  kind: StockMovementKind;
  physicalDeltaMilli: number;
  reservedDeltaMilli: number;
  note: string | null;
  userName: string | null;
  at: Date;
}

export async function listStockMovements(tx: Tx, itemId: string, limit: number): Promise<StockMovementRow[]> {
  const rows = await tx
    .select({
      id: stockMovements.id,
      kind: stockMovements.kind,
      physicalDeltaMilli: stockMovements.physicalDeltaMilli,
      reservedDeltaMilli: stockMovements.reservedDeltaMilli,
      note: stockMovements.note,
      userName: users.displayName,
      at: stockMovements.at,
    })
    .from(stockMovements)
    .leftJoin(users, and(eq(users.organizationId, stockMovements.organizationId), eq(users.id, stockMovements.userId)))
    .where(eq(stockMovements.itemId, itemId))
    .orderBy(desc(stockMovements.at), desc(sql`stock_movements.ctid`))
    .limit(Math.min(Math.max(limit, 1), 100));
  return rows.map((r) => ({ ...r, physicalDeltaMilli: Number(r.physicalDeltaMilli), reservedDeltaMilli: Number(r.reservedDeltaMilli), userName: r.userName ?? null }));
}
