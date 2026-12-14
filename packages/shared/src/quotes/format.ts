/** Affichage seulement (écrans, PDF) : aucun calcul. */
function groupThousands(n: number): string {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, " ");
}

/** Centimes → « 1 234,50 € ». */
export function formatCents(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}${groupThousands(Math.trunc(abs / 100))},${String(abs % 100).padStart(2, "0")} €`;
}

/** Millièmes → « 12,5 », « 1 000 ». */
export function formatQtyNumber(qtyMilli: number): string {
  const abs = Math.abs(qtyMilli);
  const frac = String(abs % 1000).padStart(3, "0").replace(/0+$/, "");
  return `${qtyMilli < 0 ? "-" : ""}${groupThousands(Math.trunc(abs / 1000))}${frac ? `,${frac}` : ""}`;
}
