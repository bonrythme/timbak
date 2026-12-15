/*
 * T2.6 étape 2 (ADR-037) — libellé normalisé pour reconnaître un fournisseur d'une fois sur l'autre : majuscules,
 * sans accents ni chiffres, sans les mots ajoutés par la banque, sans lettres isolées.
 */
const BANK_WORDS = new Set(["CB", "PRLV", "SEPA", "VIR", "VIREMENT", "CARTE", "FACTURE", "PAIEMENT", "PRELEVEMENT", "ECH", "DU", "LE"]);

export function normalizeLabel(raw: string): string {
  const words = raw
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toUpperCase()
    .replace(/[^A-Z]+/g, " ")
    .trim()
    .split(" ")
    .filter((w) => w.length > 1);
  // Les mots bancaires ne sont retirés qu'en tête (« PRLV SEPA ORANGE » → « ORANGE »).
  let i = 0;
  while (i < words.length && BANK_WORDS.has(words[i]!)) i++;
  return words.slice(i).join(" ");
}
