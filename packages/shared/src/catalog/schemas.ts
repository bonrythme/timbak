import { z } from "zod";
import { STOCK_MOVEMENT_KINDS } from "../stock/movements.js";
import { STOCK_STATES } from "../stock/status.js";
import { STOCK_UNITS } from "../stock/units.js";
import { ACTIVITY_TYPES_BY_TAX } from "../tax-rates/schemas.js";

/** Catalogue (T2.1, ADR-025) : articles comptés en stock et prestations sans stock, dans une seule liste (choix de Nicolas). */
export const CATALOG_KINDS = ["ARTICLE", "PRESTATION"] as const;
export type CatalogKind = (typeof CATALOG_KINDS)[number];
export const VAT_CATEGORIES = ACTIVITY_TYPES_BY_TAX.TVA;
export type VatCategory = (typeof VAT_CATEGORIES)[number];

export const MAX_PRICE_CENTS = 100_000_000;
export const MAX_CATALOG_ITEMS = 500;

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
const text = (min: number, max: number) =>
  z
    .string()
    .trim()
    .min(min)
    .max(max)
    .refine((v) => !CONTROL.test(v), "caractère interdit");

const price = z.number().int().min(0).max(MAX_PRICE_CENTS);

export const catalogItemInputSchema = z
  .object({
    kind: z.enum(CATALOG_KINDS),
    label: text(1, 120),
    reference: text(0, 40)
      .nullable()
      .transform((v) => (v ? v : null)),
    unit: z.enum(STOCK_UNITS),
    unitPriceCents: price,
    vatCategory: z.enum(VAT_CATEGORIES),
    purchasePriceCents: price.nullable(),
    /** T4.1 étape 2 (ADR-045) : facultatifs ; absents à la modification = inchangés. */
    onRequestLink: z.boolean().optional(),
    restockDays: z.number().int().min(0).max(120).nullable().optional(),
    durationMinutes: z.number().int().min(15).max(1440).nullable().optional(),
  })
  .strict();
export type CatalogItemInput = z.infer<typeof catalogItemInputSchema>;
/** Même forme : le changement de type est refusé par le serveur (et la base) dès qu'un mouvement existe. */
export const catalogItemUpdateSchema = catalogItemInputSchema;

const note = text(0, 200).optional();
export const receptionInputSchema = z.object({ quantity: z.string().max(20), note }).strict();
export const recountInputSchema = z.object({ counted: z.string().max(20), note }).strict();

const qty = z.number().int();
export const stockSummarySchema = z
  .object({
    physicalMilli: qty,
    reservedMilli: qty.min(0),
    sellableMilli: qty,
    state: z.enum(STOCK_STATES),
    missingMilli: qty.positive().optional(),
  })
  .strict();

/** Fiche vue par le dirigeant (prix d'achat compris). Aucun schéma salarié en T2.1 : le salarié n'a pas accès. */
export const catalogItemAdminDtoSchema = z
  .object({
    id: z.uuid(),
    kind: z.enum(CATALOG_KINDS),
    label: z.string(),
    reference: z.string().nullable(),
    unit: z.enum(STOCK_UNITS),
    unitPriceCents: price,
    vatCategory: z.enum(VAT_CATEGORIES),
    purchasePriceCents: price.nullable(),
    archived: z.boolean(),
    hasMovements: z.boolean(),
    onRequestLink: z.boolean(),
    restockDays: z.number().int().nullable(),
    durationMinutes: z.number().int().nullable(),
    stock: stockSummarySchema.nullable(),
  })
  .strict();
export type CatalogItemAdminDto = z.infer<typeof catalogItemAdminDtoSchema>;

export const stockMovementDtoSchema = z
  .object({
    id: z.uuid(),
    kind: z.enum(STOCK_MOVEMENT_KINDS),
    physicalDeltaMilli: qty,
    reservedDeltaMilli: qty,
    note: z.string().nullable(),
    userName: z.string().nullable(),
    at: z.string(),
  })
  .strict();
export type StockMovementDto = z.infer<typeof stockMovementDtoSchema>;

export const vatCategoryOptionSchema = z.object({ category: z.enum(VAT_CATEGORIES), rateBp: z.number().int(), label: z.string() }).strict();
export type VatCategoryOption = z.infer<typeof vatCategoryOptionSchema>;
export const vatCategoriesDtoSchema = z.object({ confirmed: z.boolean(), chargesVat: z.boolean(), options: z.array(vatCategoryOptionSchema) }).strict();
export type VatCategoriesDto = z.infer<typeof vatCategoriesDtoSchema>;
