/** Taux en points de base → texte français (1230 → « 12,30 % », 2000 → « 20 % »). Affichage seulement. */
export function formatBasisPoints(bp: number): string {
  const whole = Math.trunc(bp / 100);
  const cents = bp % 100;
  return cents === 0 ? `${whole} %` : `${whole},${String(cents).padStart(2, "0")} %`;
}

/** `AAAA-MM-JJ` → `JJ/MM/AAAA`. */
export function formatIsoDate(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
}

/** Prix tapé en euros (« 90 », « 90,50 », « 1 250,99 ») → centimes entiers, par lecture du texte (aucun calcul à virgule). */
export function parseEuros(text: string): number | null {
  const m = /^(\d{1,7})(?:[.,](\d{1,2}))?$/.exec(text.replace(/[\s  ]/g, ""));
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? "0").padEnd(2, "0"));
}
