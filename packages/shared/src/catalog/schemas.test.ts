import { describe, expect, it } from "vitest";
import { catalogItemAdminDtoSchema, catalogItemInputSchema, catalogItemUpdateSchema, receptionInputSchema, recountInputSchema } from "./schemas.js";

const ok = { kind: "ARTICLE", label: "Radiateur 1500 W", reference: null, unit: "PIECE", unitPriceCents: 18_900, vatCategory: "NORMAL", purchasePriceCents: null };

describe("catalogItemInputSchema", () => {
  it("accepte une fiche complète et rogne le nom", () => {
    expect(catalogItemInputSchema.parse({ ...ok, label: "  Radiateur 1500 W " }).label).toBe("Radiateur 1500 W");
  });
  it("refuse un caractère de contrôle, un nom vide ou trop long", () => {
    expect(catalogItemInputSchema.safeParse({ ...ok, label: "Radia\u0007teur" }).success).toBe(false);
    expect(catalogItemInputSchema.safeParse({ ...ok, label: "   " }).success).toBe(false);
    expect(catalogItemInputSchema.safeParse({ ...ok, label: "x".repeat(121) }).success).toBe(false);
  });
  it("refuse un prix négatif, non entier ou trop grand", () => {
    expect(catalogItemInputSchema.safeParse({ ...ok, unitPriceCents: -1 }).success).toBe(false);
    expect(catalogItemInputSchema.safeParse({ ...ok, unitPriceCents: 10.5 }).success).toBe(false);
    expect(catalogItemInputSchema.safeParse({ ...ok, unitPriceCents: 100_000_001 }).success).toBe(false);
    expect(catalogItemInputSchema.safeParse({ ...ok, purchasePriceCents: -5 }).success).toBe(false);
  });
  it("refuse une unité, une TVA ou un type inconnus, et les clés en trop", () => {
    expect(catalogItemInputSchema.safeParse({ ...ok, unit: "TONNE" }).success).toBe(false);
    expect(catalogItemInputSchema.safeParse({ ...ok, vatCategory: "SUPER" }).success).toBe(false);
    expect(catalogItemInputSchema.safeParse({ ...ok, kind: "SERVICE" }).success).toBe(false);
    expect(catalogItemInputSchema.safeParse({ ...ok, organizationId: "x" }).success).toBe(false);
  });
  it("référence facultative, rognée, 40 caractères au plus ; vide → null", () => {
    expect(catalogItemInputSchema.parse({ ...ok, reference: " R-12 " }).reference).toBe("R-12");
    expect(catalogItemInputSchema.parse({ ...ok, reference: "  " }).reference).toBeNull();
    expect(catalogItemInputSchema.safeParse({ ...ok, reference: "x".repeat(41) }).success).toBe(false);
  });
});

describe("catalogItemUpdateSchema", () => {
  it("accepte le type (le serveur refuse le changement s'il y a des mouvements)", () => {
    expect(catalogItemUpdateSchema.safeParse(ok).success).toBe(true);
  });
});

describe("saisies de stock", () => {
  it("quantité en texte, note facultative ≤ 200 sans contrôle", () => {
    expect(receptionInputSchema.parse({ quantity: "10" })).toEqual({ quantity: "10" });
    expect(receptionInputSchema.safeParse({ quantity: "10", note: "x".repeat(201) }).success).toBe(false);
    expect(recountInputSchema.safeParse({ counted: "8", note: "a\u0000" }).success).toBe(false);
    expect(recountInputSchema.safeParse({ counted: "8", extra: 1 }).success).toBe(false);
  });
});

describe("catalogItemAdminDtoSchema", () => {
  it("une prestation n'a pas de stock ; un article en a un", () => {
    const base = { ...ok, id: "00000000-0000-4000-8000-000000000001", archived: false, hasMovements: false, onRequestLink: false, restockDays: null, durationMinutes: null };
    expect(catalogItemAdminDtoSchema.safeParse({ ...base, kind: "PRESTATION", stock: null }).success).toBe(true);
    expect(catalogItemAdminDtoSchema.safeParse({ ...base, stock: { physicalMilli: 15_000, reservedMilli: 3_000, sellableMilli: 12_000, state: "DISPONIBLE" } }).success).toBe(true);
    expect(catalogItemAdminDtoSchema.safeParse({ ...base, stock: { physicalMilli: 1, reservedMilli: 3, sellableMilli: -2, state: "A_COMMANDER", missingMilli: 2 } }).success).toBe(true);
  });
});
