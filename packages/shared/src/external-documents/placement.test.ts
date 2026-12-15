import { describe, expect, it } from "vitest";
import { BLOCK_BASE, BLOCK_SIZES, displaySize, ghostBox, withPlacement, paraphAllPages, placementBox, documentSignRequestSchema, type PageGeometry, type Placement } from "./index.js";

const A4: PageGeometry = { box: { x: 0, y: 0, width: 595, height: 842 }, rotation: 0 };
const at = (x: number, y: number, o: Partial<Placement> = {}): Placement => ({ page: 1, x, y, size: "NORMAL", kind: "COMPLET", ...o });
const sha = "a".repeat(64);

/** Point PDF d'un point local du bloc (lx vers la droite à l'écran, ly vers le haut). */
function toPdf(b: ReturnType<typeof placementBox>, lx: number, ly: number) {
  const t = (b.rotation * Math.PI) / 180;
  return { X: b.origin.x + lx * Math.cos(t) - ly * Math.sin(t), Y: b.origin.y + lx * Math.sin(t) + ly * Math.cos(t) };
}
const close = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThan(1e-6);

describe("placement du bloc de signature (T3.3)", () => {
  it("centre d'une page A4 droite : bloc centré, sans rotation", () => {
    const b = placementBox(A4, at(0.5, 0.5));
    expect(b.rotation).toBe(0);
    expect(b.width).toBe(BLOCK_BASE.COMPLET.width);
    close(b.origin.x + b.width / 2, 297.5);
    close(b.origin.y + b.height / 2, 421);
  });

  it("clic tout au bord : bloc collé au coin, jamais dehors", () => {
    const b = placementBox(A4, at(0.99, 0.99));
    close(b.origin.x + b.width, 595);
    close(b.origin.y, 0);
    const c = placementBox(A4, at(0, 0));
    close(c.origin.x, 0);
    close(c.origin.y + c.height, 842);
  });

  it("tailles : petit, normal, grand ; paraphe plus petit", () => {
    expect(placementBox(A4, at(0.5, 0.5, { size: "PETIT" })).width).toBeCloseTo(BLOCK_BASE.COMPLET.width * BLOCK_SIZES.PETIT);
    expect(placementBox(A4, at(0.5, 0.5, { size: "GRAND" })).width).toBeCloseTo(BLOCK_BASE.COMPLET.width * BLOCK_SIZES.GRAND);
    expect(placementBox(A4, at(0.5, 0.5, { kind: "PARAPHE" })).width).toBe(BLOCK_BASE.PARAPHE.width);
  });

  // Page tournée (/Rotate) : le coin « en bas à droite » vu à l'écran doit tomber sur le bon coin du PDF.
  it.each([
    [0, { X: 595, Y: 0 }],
    [90, { X: 595, Y: 842 }],
    [180, { X: 0, Y: 842 }],
    [270, { X: 0, Y: 0 }],
  ] as const)("rotation %i : clic en bas à droite → coin PDF attendu, bloc droit à l'écran", (rotation, corner) => {
    const b = placementBox({ ...A4, rotation }, at(1, 1));
    expect(b.rotation).toBe(rotation);
    // Coin bas-droite du bloc à l'écran = point local (largeur, 0).
    const p = toPdf(b, b.width, 0);
    close(p.X, corner.X);
    close(p.Y, corner.Y);
    expect(displaySize({ ...A4, rotation })).toEqual(rotation % 180 === 0 ? { width: 595, height: 842 } : { width: 842, height: 595 });
  });

  it("zone visible décalée (scan) : fractions mesurées dans la zone visible", () => {
    const scan: PageGeometry = { box: { x: 10, y: 20, width: 500, height: 700 }, rotation: 0 };
    const b = placementBox(scan, at(0.5, 0.5));
    close(b.origin.x + b.width / 2, 260);
    close(b.origin.y + b.height / 2, 370);
    const corner = placementBox(scan, at(0, 1));
    close(corner.origin.x, 10);
    close(corner.origin.y, 20);
  });

  it("page minuscule : bloc réduit pour tenir dans la page", () => {
    const b = placementBox({ box: { x: 0, y: 0, width: 100, height: 50 }, rotation: 0 }, at(0.5, 0.5));
    expect(b.width).toBeLessThanOrEqual(100);
    expect(b.height).toBeLessThanOrEqual(50);
    close(b.width / b.height, BLOCK_BASE.COMPLET.width / BLOCK_BASE.COMPLET.height);
  });

  it("demande de signature : deux blocs sur la même page refusés ; 1 à 50 blocs ; versions attendues", () => {
    const base = { expectedSha256: sha, baseSeq: 0, expectedLatestSeq: 0 };
    expect(documentSignRequestSchema.safeParse({ ...base, placements: [at(0.2, 0.2), at(0.5, 0.5, { page: 2 })] }).success).toBe(true);
    expect(documentSignRequestSchema.safeParse({ ...base, placements: [at(0.2, 0.2), at(0.5, 0.5)] }).success).toBe(false);
    expect(documentSignRequestSchema.safeParse({ ...base, placements: [] }).success).toBe(false);
    expect(documentSignRequestSchema.safeParse({ ...base, placements: [at(1.2, 0.5)] }).success).toBe(false);
    expect(documentSignRequestSchema.safeParse({ expectedSha256: sha, baseSeq: 0, placements: [at(0.5, 0.5)] }).success).toBe(false);
  });

  it("parapher toutes les pages : un petit paraphe sur chaque page qui n'a pas de bloc", () => {
    const p = paraphAllPages(3, [at(0.5, 0.8, { page: 2 })]);
    expect(p.map((x) => x.page)).toEqual([1, 3]);
    expect(p[0]).toEqual({ page: 1, x: 0.9, y: 0.94, size: "PETIT", kind: "PARAPHE" });
  });
});

describe("cadre fantôme à l'écran", () => {
  it("même taille et même bornage que le bloc posé, en points affichés depuis le haut", () => {
    const g: PageGeometry = { box: { x: 0, y: 0, width: 595, height: 842 }, rotation: 0 };
    const p = { page: 1, x: 0.99, y: 0.99, size: "NORMAL", kind: "COMPLET" } as const;
    const b = placementBox(g, p);
    const ghost = ghostBox(displaySize(g), p);
    expect(ghost).toEqual({ left: b.origin.x, top: 842 - b.origin.y - b.height, width: b.width, height: b.height });
    expect(ghost.left + ghost.width).toBeCloseTo(595);
  });
  it("un seul bloc par page : le nouveau remplace l'ancien de la même page, l'ordre des pages est gardé", () => {
    const a = { page: 2, x: 0.1, y: 0.1, size: "NORMAL", kind: "COMPLET" } as const;
    const b = { page: 1, x: 0.5, y: 0.5, size: "PETIT", kind: "PARAPHE" } as const;
    const c = { page: 2, x: 0.8, y: 0.8, size: "GRAND", kind: "COMPLET" } as const;
    expect(withPlacement(withPlacement([a], b), c)).toEqual([b, c]);
  });
});
