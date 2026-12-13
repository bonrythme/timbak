import { sellable, type StockLevel } from "./movements.js";

export const STOCK_STATES = ["DISPONIBLE", "EPUISE", "A_COMMANDER", "A_VERIFIER"] as const;
export type StockState = (typeof STOCK_STATES)[number];
export type StockStatus = { state: Exclude<StockState, "A_COMMANDER"> } | { state: "A_COMMANDER"; missingMilli: number };

/** État affiché d'un article. Un stock physique négatif passe avant tout (comptage à refaire). */
export function stockStatus(level: StockLevel): StockStatus {
  if (level.physicalMilli < 0) return { state: "A_VERIFIER" };
  const s = sellable(level);
  if (s < 0) return { state: "A_COMMANDER", missingMilli: -s };
  return { state: s === 0 ? "EPUISE" : "DISPONIBLE" };
}
