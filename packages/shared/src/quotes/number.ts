/** Numéro lisible d'un devis signé : D-2026-0001 (attribué par le serveur à la signature). */
export function formatQuoteNumber(year: number, n: number): string {
  if (!Number.isInteger(year) || !Number.isInteger(n) || n < 1) throw new RangeError(`numéro de devis invalide : ${year}/${n}`);
  return `D-${year}-${String(n).padStart(4, "0")}`;
}
