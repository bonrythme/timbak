/** num × a ÷ b arrondi au plus proche, moitié vers le haut en valeur absolue (symétrique pour les négatifs) ; 0 si b = 0. */
export function mulDivRound(num: number, a: number, b: number): number {
  if (b === 0) return 0;
  const n = BigInt(num) * BigInt(a);
  const d = BigInt(b);
  const neg = n < 0n !== d < 0n;
  const an = n < 0n ? -n : n;
  const ad = d < 0n ? -d : d;
  const q = (2n * an + ad) / (2n * ad);
  return Number(neg ? -q : q);
}
