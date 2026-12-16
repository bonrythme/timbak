import { REQUEST_LIMITS } from "@timbak/shared";

/*
 * Texte lisible d'un email (T4.1 étape 2, ADR-045) : le texte brut s'il existe, sinon le HTML réduit à son texte
 * (scripts, styles et balises retirés, entités décodées). Rien n'est interprété : le résultat est une donnée, coupée
 * à 20 000 caractères. Les lignes d'un transfert (« De : … », « > … ») sont gardées : elles portent le client d'origine.
 */
const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", eacute: "é", egrave: "è", agrave: "à", ccedil: "ç", ecirc: "ê", ocirc: "ô", euro: "€" };

function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? Number.parseInt(e.slice(2), 16) : Number(e.slice(1));
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : "";
    }
    return NAMED[e.toLowerCase()] ?? m;
  });
}

export function htmlToText(html: string): string {
  return decode(
    html
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/<(script|style|head|title|template)\b[\s\S]*?<\/\1\s*>/gi, "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|li|tr|h[1-6]|blockquote)\s*>/gi, "\n")
      .replace(/<[^>]*>/g, ""),
  );
}

export function emailText(input: { text?: string | null; html?: string | null }): string {
  const raw = input.text?.trim() ? input.text : input.html ? htmlToText(input.html) : "";
  const clean = raw
    .replace(/\r\n?/g, "\n")
    .replace(/[\t ]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  const chars = Array.from(clean);
  return chars.length > REQUEST_LIMITS.pasteChars ? chars.slice(0, REQUEST_LIMITS.pasteChars).join("") : clean;
}
