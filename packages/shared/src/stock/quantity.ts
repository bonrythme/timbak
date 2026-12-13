import { isWholeForUnit, MAX_QTY_MILLI, MILLI, type StockUnit, UNIT_LABELS } from "./units.js";

export type QuantityError = "QUANTITE_INVALIDE" | "UNITE_ENTIERE";

/** Quantité tapée (« 12,5 », « 1 000 ») → millièmes entiers, par lecture du texte (aucun calcul à virgule). Jamais négative. */
export function parseQuantity(text: string, unit: StockUnit): number | { error: QuantityError } {
  const m = /^(\d{1,7})(?:[.,](\d{1,3}))?$/.exec(text.replace(/[\s  ]/g, ""));
  if (!m) return { error: "QUANTITE_INVALIDE" };
  const q = Number(m[1]) * MILLI + Number((m[2] ?? "0").padEnd(3, "0"));
  if (q > MAX_QTY_MILLI) return { error: "QUANTITE_INVALIDE" };
  if (!isWholeForUnit(q, unit)) return { error: "UNITE_ENTIERE" };
  return q;
}

function groupThousands(n: number): string {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, " ");
}

/** Millièmes → « 12,5 m² », « 1 pièce », « 1 234,5 mètres ». Affichage seulement. */
export function formatQuantity(qtyMilli: number, unit: StockUnit): string {
  const sign = qtyMilli < 0 ? "-" : "";
  const abs = Math.abs(qtyMilli);
  const whole = Math.trunc(abs / MILLI);
  const frac = String(abs % MILLI).padStart(3, "0").replace(/0+$/, "");
  const number = `${sign}${groupThousands(whole)}${frac ? `,${frac}` : ""}`;
  const label = abs >= 2 * MILLI ? UNIT_LABELS[unit].plural : UNIT_LABELS[unit].singular;
  return `${number} ${label}`;
}
