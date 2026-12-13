/** Caractères du codage WinAnsi hors ASCII et Latin-1 (polices standard PDF, dont Helvetica). */
const CP1252_EXTRA = new Set("€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ");

function writable(ch: string): boolean {
  const c = ch.codePointAt(0)!;
  return (c >= 0x20 && c <= 0x7e) || (c >= 0xa0 && c <= 0xff) || CP1252_EXTRA.has(ch);
}

/**
 * Texte prêt pour la police du PDF (Helvetica) : forme composée, espaces et caractères de contrôle normalisés,
 * tout caractère que la police ne sait pas écrire remplacé par « ? ». Jamais d'erreur.
 */
export function pdfSafeText(s: string): string {
  return [...s.normalize("NFC").replace(/[\s\u0000-\u001f\u007f-\u009f]+/g, " ").trim()].map((ch) => (writable(ch) ? ch : "?")).join("");
}
