import { sql } from "drizzle-orm";
import { bigint, boolean, check, foreignKey, index, integer, pgEnum, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { organizations } from "./organizations.js";
import { taxActivityType } from "./tax-rates.js";
import { users } from "./users.js";

export const catalogKind = pgEnum("catalog_kind", ["ARTICLE", "PRESTATION"]);
export const stockUnit = pgEnum("stock_unit", ["PIECE", "HEURE", "JOUR", "M2", "M3", "METRE", "KG", "LITRE", "FORFAIT"]);
export const stockMovementKind = pgEnum("stock_movement_kind", ["RECEPTION", "RECOMPTE", "RESERVATION", "LIBERATION", "SORTIE_RESERVEE", "SORTIE_DIRECTE", "RETOUR_CLIENT"]);

/**
 * Catalogue (T2.1, ADR-025) : articles comptés en stock et prestations. Lisible et modifiable seulement par un `ADMIN`
 * de l'entreprise ou une tâche de fond (`SYSTEM`) — politique RLS de la migration 0009. Jamais supprimé : archivé.
 * `vat_category` est une catégorie de la table `tax_rates` (le taux est relu au moment du devis, règle 5).
 */
export const catalogItems = pgTable(
  "catalog_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    kind: catalogKind("kind").notNull(),
    label: text("label").notNull(),
    reference: text("reference"),
    unit: stockUnit("unit").notNull(),
    unitPriceCents: integer("unit_price_cents").notNull(),
    vatCategory: taxActivityType("vat_category").notNull(),
    purchasePriceCents: integer("purchase_price_cents"),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    /** T4.1 étape 2 (ADR-045) : libellé et unité visibles sur le lien de demande public (jamais le prix). */
    onRequestLink: boolean("on_request_link").notNull().default(false),
    /** Délai habituel pour en recevoir, en jours (facultatif). */
    restockDays: integer("restock_days"),
    /** Durée habituelle d'une unité, en minutes (facultatif) : sert à chercher un créneau. */
    durationMinutes: integer("duration_minutes"),
    createdBy: uuid("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("catalog_items_org_id_uq").on(t.organizationId, t.id),
    uniqueIndex("catalog_items_org_label_uq").on(t.organizationId, sql`lower(${t.label})`).where(sql`${t.archivedAt} IS NULL`),
    foreignKey({ name: "catalog_items_creator_same_org_fk", columns: [t.organizationId, t.createdBy], foreignColumns: [users.organizationId, users.id] }),
    check("catalog_items_label", sql`char_length(${t.label}) BETWEEN 1 AND 120 AND ${t.label} !~ '[[:cntrl:]]'`),
    check("catalog_items_reference", sql`${t.reference} IS NULL OR (char_length(${t.reference}) BETWEEN 1 AND 40 AND ${t.reference} !~ '[[:cntrl:]]')`),
    check("catalog_items_prices", sql`${t.unitPriceCents} BETWEEN 0 AND 100000000 AND (${t.purchasePriceCents} IS NULL OR ${t.purchasePriceCents} BETWEEN 0 AND 100000000)`),
    check("catalog_items_restock", sql`${t.restockDays} IS NULL OR ${t.restockDays} BETWEEN 0 AND 120`),
    check("catalog_items_duration", sql`${t.durationMinutes} IS NULL OR ${t.durationMinutes} BETWEEN 15 AND 1440`),
    check("catalog_items_vat", sql`${t.vatCategory} IN ('NORMAL', 'INTERMEDIAIRE', 'REDUIT', 'PARTICULIER', 'DOM_1_75', 'DOM_1_05')`),
  ],
);

/**
 * Historique du stock (T2.1, ADR-025) : fait foi, en ajout seulement (déclencheur). Chaque ajout met `stock_levels`
 * à jour dans la même transaction (déclencheur de la migration 0009). Signes contrôlés par type : même table que
 * `deltaSignsValid` dans `@timbak/shared`.
 */
export const stockMovements = pgTable(
  "stock_movements",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    itemId: uuid("item_id").notNull(),
    kind: stockMovementKind("kind").notNull(),
    physicalDeltaMilli: bigint("physical_delta_milli", { mode: "number" }).notNull(),
    reservedDeltaMilli: bigint("reserved_delta_milli", { mode: "number" }).notNull(),
    note: text("note"),
    sourceKind: text("source_kind"),
    sourceId: uuid("source_id"),
    userId: uuid("user_id"),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "stock_movements_item_same_org_fk", columns: [t.organizationId, t.itemId], foreignColumns: [catalogItems.organizationId, catalogItems.id] }),
    foreignKey({ name: "stock_movements_user_same_org_fk", columns: [t.organizationId, t.userId], foreignColumns: [users.organizationId, users.id] }),
    check(
      "stock_movements_signs",
      sql`CASE ${t.kind}::text
        WHEN 'RECEPTION' THEN ${t.physicalDeltaMilli} > 0 AND ${t.reservedDeltaMilli} = 0
        WHEN 'RECOMPTE' THEN ${t.reservedDeltaMilli} = 0
        WHEN 'RESERVATION' THEN ${t.physicalDeltaMilli} = 0 AND ${t.reservedDeltaMilli} > 0
        WHEN 'LIBERATION' THEN ${t.physicalDeltaMilli} = 0 AND ${t.reservedDeltaMilli} < 0
        WHEN 'SORTIE_RESERVEE' THEN ${t.physicalDeltaMilli} < 0 AND ${t.reservedDeltaMilli} = ${t.physicalDeltaMilli}
        WHEN 'SORTIE_DIRECTE' THEN ${t.physicalDeltaMilli} < 0 AND ${t.reservedDeltaMilli} = 0
        WHEN 'RETOUR_CLIENT' THEN ${t.physicalDeltaMilli} > 0 AND ${t.reservedDeltaMilli} = 0
      END`,
    ),
    check("stock_movements_bounds", sql`abs(${t.physicalDeltaMilli}) <= 2000000000 AND abs(${t.reservedDeltaMilli}) <= 1000000000`),
    check("stock_movements_note", sql`${t.note} IS NULL OR (char_length(${t.note}) <= 200 AND ${t.note} !~ '[[:cntrl:]]')`),
    check("stock_movements_source", sql`(${t.sourceKind} IS NULL) = (${t.sourceId} IS NULL) AND (${t.sourceKind} IS NULL OR ${t.sourceKind} IN ('DEVIS', 'FACTURE'))`),
    index("stock_movements_item_at_idx").on(t.organizationId, t.itemId, t.at),
  ],
);

/** Solde par article, tenu uniquement par le déclencheur d'ajout de `stock_movements` (l'API ne peut pas l'écrire). */
export const stockLevels = pgTable(
  "stock_levels",
  {
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    itemId: uuid("item_id").notNull(),
    physicalMilli: bigint("physical_milli", { mode: "number" }).notNull().default(0),
    reservedMilli: bigint("reserved_milli", { mode: "number" }).notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "stock_levels_pk", columns: [t.organizationId, t.itemId] }),
    foreignKey({ name: "stock_levels_item_same_org_fk", columns: [t.organizationId, t.itemId], foreignColumns: [catalogItems.organizationId, catalogItems.id] }),
    check("stock_levels_reserved_non_negative", sql`${t.reservedMilli} >= 0`),
    check("stock_levels_bounds", sql`abs(${t.physicalMilli}) <= 1000000000 AND ${t.reservedMilli} <= 1000000000`),
  ],
);
