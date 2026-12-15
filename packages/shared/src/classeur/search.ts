/*
 * Recherche globale (Classeur, ADR-043) : lecture de la saisie, logique pure. La comparaison sans accents se fait de la
 * même façon en base : `lower(translate(col, FOLD_FROM, FOLD_TO))` — remplacements 1 pour 1 seulement (`translate`).
 */
export const FOLD_FROM = "àâäáãåÀÂÄÁÃÅçÇéèêëÉÈÊËíìîïÍÌÎÏñÑóòôöõÓÒÔÖÕúùûüÚÙÛÜýÿÝŸ";
export const FOLD_TO = "aaaaaaaaaaaacceeeeeeeeiiiiiiiinnoooooooooouuuuuuuuyyyy";

const FOLD = new Map([...FOLD_FROM].map((c, i) => [c, FOLD_TO[i]!]));

/** Minuscules (lettres ASCII, comme `lower` en base) sans accents (table fixe). */
export function foldText(s: string): string {
  return [...s].map((c) => FOLD.get(c) ?? c).join("").replace(/[A-Z]/g, (c) => c.toLowerCase());
}

export interface ParsedQuery {
  /** Texte replié (minuscules, sans accents, espaces simples). */
  text: string;
  /** Saisie qui ressemble à un numéro de pièce (« 12 », « F-2026-0012 », « 2026-0012 »), en majuscules. */
  number: string | null;
  /** Montant exact en centimes si la saisie n'est qu'un montant (« 450 », « 450,5 », « 1 200,50 € »). */
  amountCents: number | null;
}

const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const NUMBER = /^[A-Za-z]{0,3}-?\d[\d-]*$/;
const AMOUNT = /^(\d{1,9})(?:[.,](\d{1,2}))?$/;

export function parseSearchQuery(raw: string): ParsedQuery | null {
  if (CONTROL.test(raw)) return null;
  const q = raw.trim().replace(/\s+/g, " ");
  if (q.length > 80 || q.length === 0) return null;
  if (q.length < 2 && !/^\d$/.test(q)) return null;
  const compact = q.replace(/\s*€$/, "").replace(/(\d) (?=\d)/g, "$1");
  const m = AMOUNT.exec(compact);
  const amountCents = m ? Number(m[1]) * 100 + (m[2] ? Number(m[2].padEnd(2, "0")) : 0) : null;
  return { text: foldText(q), number: NUMBER.test(q) ? q.toUpperCase() : null, amountCents };
}

/** Motif `LIKE … ESCAPE '\'` qui cherche le texte tel quel, n'importe où (`%`, `_` et `\` ne sont pas des jokers). */
export function likePattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** Nombre de mots comparés au plus (T4.1, décision de Nicolas). */
export const SEARCH_MAX_WORDS = 5;

/**
 * Mots de la saisie, repliés, dans l'ordre : 5 au plus, chaînes vides et doublons retirés. Aucun mot court n'est retiré
 * (« De La Tour » garde « de » et « la »). Chaque mot doit se trouver dans le même champ (`AND`), dans n'importe quel ordre.
 */
export function searchWords(raw: string): string[] {
  const out: string[] = [];
  for (const w of foldText(raw).split(/\s+/)) {
    if (w.length === 0 || out.includes(w)) continue;
    out.push(w);
    if (out.length === SEARCH_MAX_WORDS) break;
  }
  return out;
}
