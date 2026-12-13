/** Unités du catalogue (T2.1, ADR-025). Les quantités sont des entiers en millièmes d'unité (1,5 m² = 1 500). */
export const STOCK_UNITS = ["PIECE", "HEURE", "JOUR", "M2", "M3", "METRE", "KG", "LITRE", "FORFAIT"] as const;
export type StockUnit = (typeof STOCK_UNITS)[number];

export const UNIT_LABELS: Readonly<Record<StockUnit, { singular: string; plural: string; decimals: 0 | 3 }>> = {
  PIECE: { singular: "pièce", plural: "pièces", decimals: 0 },
  HEURE: { singular: "heure", plural: "heures", decimals: 3 },
  JOUR: { singular: "jour", plural: "jours", decimals: 3 },
  M2: { singular: "m²", plural: "m²", decimals: 3 },
  M3: { singular: "m³", plural: "m³", decimals: 3 },
  METRE: { singular: "mètre", plural: "mètres", decimals: 3 },
  KG: { singular: "kg", plural: "kg", decimals: 3 },
  LITRE: { singular: "litre", plural: "litres", decimals: 3 },
  FORFAIT: { singular: "forfait", plural: "forfaits", decimals: 0 },
};

/** 1 unité = 1 000 millièmes. */
export const MILLI = 1_000;
/** Borne d'une quantité ou d'un solde, en millièmes (1 million d'unités). */
export const MAX_QTY_MILLI = 1_000_000_000;

/** Une quantité en millièmes est-elle acceptable pour cette unité (entière pour pièce et forfait) ? */
export function isWholeForUnit(qtyMilli: number, unit: StockUnit): boolean {
  return UNIT_LABELS[unit].decimals === 3 || qtyMilli % MILLI === 0;
}
