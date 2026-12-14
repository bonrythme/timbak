import { MAX_QTY_MILLI } from "./units.js";

/** Solde d'un article, en millièmes d'unité. `physicalMilli` peut être négatif (stock à vérifier), `reservedMilli` jamais. */
export interface StockLevel {
  physicalMilli: number;
  reservedMilli: number;
}

/** Mouvements de stock (conception T2.1 §5). Réception et recompte en T2.1 ; réservation et libération en T2.2 ; sorties et retours client (avoir) en T2.3. */
export const STOCK_MOVEMENT_KINDS = ["RECEPTION", "RECOMPTE", "RESERVATION", "LIBERATION", "SORTIE_RESERVEE", "SORTIE_DIRECTE", "RETOUR_CLIENT"] as const;
export type StockMovementKind = (typeof STOCK_MOVEMENT_KINDS)[number];

export interface StockDeltas {
  physicalDelta: number;
  reservedDelta: number;
}
export type MovementError = "QUANTITE_INVALIDE" | "LIBERATION_TROP_GRANDE" | "SORTIE_TROP_GRANDE" | "RECOMPTE_NEGATIF" | "SOLDE_HORS_BORNES";

const inBounds = (n: number) => Number.isSafeInteger(n) && Math.abs(n) <= MAX_QTY_MILLI;

/**
 * Effet d'un mouvement sur le solde. Pour `RECOMPTE`, `qtyMilli` est la quantité comptée (≥ 0) et l'écart est calculé
 * sur le solde fourni (le serveur le lit sous verrou). Pour les autres, `qtyMilli` est la quantité déplacée (> 0).
 * Une réservation au-delà du stock est permise (choix de Nicolas, 13/12) ; une libération ou une sortie réservée
 * supérieure au réservé ne l'est jamais.
 */
export function movementDeltas(kind: StockMovementKind, qtyMilli: number, level: StockLevel): StockDeltas | { error: MovementError } {
  if (!Number.isSafeInteger(qtyMilli) || qtyMilli > MAX_QTY_MILLI) return { error: "QUANTITE_INVALIDE" };
  let d: StockDeltas;
  if (kind === "RECOMPTE") {
    if (qtyMilli < 0) return { error: "RECOMPTE_NEGATIF" };
    d = { physicalDelta: qtyMilli - level.physicalMilli, reservedDelta: 0 };
  } else {
    if (qtyMilli <= 0) return { error: "QUANTITE_INVALIDE" };
    switch (kind) {
      case "RECEPTION":
        d = { physicalDelta: qtyMilli, reservedDelta: 0 };
        break;
      case "RESERVATION":
        d = { physicalDelta: 0, reservedDelta: qtyMilli };
        break;
      case "LIBERATION":
        if (qtyMilli > level.reservedMilli) return { error: "LIBERATION_TROP_GRANDE" };
        d = { physicalDelta: 0, reservedDelta: -qtyMilli };
        break;
      case "SORTIE_RESERVEE":
        if (qtyMilli > level.reservedMilli) return { error: "SORTIE_TROP_GRANDE" };
        d = { physicalDelta: -qtyMilli, reservedDelta: -qtyMilli };
        break;
      case "SORTIE_DIRECTE":
        d = { physicalDelta: -qtyMilli, reservedDelta: 0 };
        break;
      case "RETOUR_CLIENT":
        d = { physicalDelta: qtyMilli, reservedDelta: 0 };
        break;
    }
  }
  const next = applyMovement(level, d);
  if (!inBounds(d.physicalDelta) || !inBounds(next.physicalMilli) || !inBounds(next.reservedMilli)) return { error: "SOLDE_HORS_BORNES" };
  return d;
}

export function applyMovement(level: StockLevel, d: StockDeltas): StockLevel {
  return { physicalMilli: level.physicalMilli + d.physicalDelta, reservedMilli: level.reservedMilli + d.reservedDelta };
}

/** Stock vendable = stock physique − stock réservé (CLAUDE.md §4, règle 6). Négatif : il manque de la marchandise. */
export function sellable(level: StockLevel): number {
  return level.physicalMilli - level.reservedMilli;
}

/** Signes permis par type de mouvement. Même table que le contrôle `stock_movements_signs` des migrations 0009 et 0012. */
export function deltaSignsValid(kind: StockMovementKind, physicalDelta: number, reservedDelta: number): boolean {
  switch (kind) {
    case "RECEPTION":
      return physicalDelta > 0 && reservedDelta === 0;
    case "RECOMPTE":
      return reservedDelta === 0;
    case "RESERVATION":
      return physicalDelta === 0 && reservedDelta > 0;
    case "LIBERATION":
      return physicalDelta === 0 && reservedDelta < 0;
    case "SORTIE_RESERVEE":
      return physicalDelta < 0 && reservedDelta === physicalDelta;
    case "SORTIE_DIRECTE":
      return physicalDelta < 0 && reservedDelta === 0;
    case "RETOUR_CLIENT":
      return physicalDelta > 0 && reservedDelta === 0;
  }
}
