import type { Placement } from "./schemas.js";

/** Facteur des 3 crans de taille. */
export const BLOCK_SIZES = Object.freeze({ PETIT: 0.75, NORMAL: 1, GRAND: 1.3 });
/** Taille de base (points PDF) : bloc complet (date, signature, tampon) et paraphe (signature seule). */
export const BLOCK_BASE = Object.freeze({ COMPLET: { width: 230, height: 92 }, PARAPHE: { width: 70, height: 35 } });

/** Zone visible de la page (CropBox bornée par la MediaBox, repli MediaBox) et rotation d'affichage (/Rotate). */
export interface PageGeometry {
  box: { x: number; y: number; width: number; height: number };
  rotation: 0 | 90 | 180 | 270;
}

/**
 * Rectangle du bloc dans le repère du PDF : `origin` = coin bas-gauche du bloc tel qu'affiché, `rotation` = angle (sens
 * inverse des aiguilles d'une montre, comme `@cantoo/pdf-lib`) à appliquer au dessin pour qu'il soit droit à l'écran.
 * Un point local (lx vers la droite à l'écran, ly vers le haut) devient origin + R(rotation)·(lx, ly).
 */
export interface PlacedBox {
  origin: { x: number; y: number };
  width: number;
  height: number;
  rotation: 0 | 90 | 180 | 270;
}

export function displaySize(g: PageGeometry): { width: number; height: number } {
  return g.rotation % 180 === 0 ? { width: g.box.width, height: g.box.height } : { width: g.box.height, height: g.box.width };
}

/** Point affiché (origine en haut à gauche, en points) → point du PDF, selon la rotation de la page (même règle que l'affichage). */
function displayToPdf(g: PageGeometry, dx: number, dy: number): { x: number; y: number } {
  const { x, y, width: w, height: h } = g.box;
  switch (g.rotation) {
    case 0:
      return { x: x + dx, y: y + h - dy };
    case 90:
      return { x: x + dy, y: y + dx };
    case 180:
      return { x: x + w - dx, y: y + dy };
    case 270:
      return { x: x + w - dy, y: y + h - dx };
  }
}

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

/** Cadre du bloc à l'écran (points affichés, origine en haut à gauche) : réduit si la page est trop petite, toujours dans la page. */
export function ghostBox(view: { width: number; height: number }, p: Placement): { left: number; top: number; width: number; height: number } {
  const base = BLOCK_BASE[p.kind];
  const scale = Math.min(BLOCK_SIZES[p.size], view.width / base.width, view.height / base.height);
  const width = base.width * scale;
  const height = base.height * scale;
  const cx = clamp(p.x * view.width, width / 2, view.width - width / 2);
  const cy = clamp(p.y * view.height, height / 2, view.height - height / 2);
  return { left: cx - width / 2, top: cy - height / 2, width, height };
}

/** Bloc au point cliqué, même cadre que le fantôme de l'écran, converti dans les coordonnées du PDF. */
export function placementBox(g: PageGeometry, p: Placement): PlacedBox {
  const b = ghostBox(displaySize(g), p);
  // Coin bas-gauche du bloc à l'écran.
  return { origin: displayToPdf(g, b.left, b.top + b.height), width: b.width, height: b.height, rotation: g.rotation };
}

/** Un seul bloc par page : le nouveau remplace celui de la même page ; liste rangée par page. */
export function withPlacement(list: readonly Placement[], p: Placement): Placement[] {
  return [...list.filter((x) => x.page !== p.page), p].sort((a, b) => a.page - b.page);
}

/** « Parapher toutes les pages » : un petit paraphe en bas à droite de chaque page qui n'a pas encore de bloc. */
export function paraphAllPages(pageCount: number, existing: readonly Placement[]): Placement[] {
  const taken = new Set(existing.map((p) => p.page));
  const out: Placement[] = [];
  for (let page = 1; page <= pageCount; page++) if (!taken.has(page)) out.push({ page, x: 0.9, y: 0.94, size: "PETIT", kind: "PARAPHE" });
  return out;
}
