/*
 * Lecture des montants et des dates tels qu'ils sont écrits dans un relevé (CSV, OFX, ou recopiés d'un PDF).
 * Montants rendus en centimes entiers ; une écriture ambiguë (« 12,345 ») est refusée plutôt que devinée.
 */

/** « 1 234,56 € », « -1234.56 », « 12,30- », « (12,30) » → centimes ; null si illisible ou ambigu. */
export function parseAmount(text: string): number | null {
  let s = text.replace(/€|eur\b/gi, "").replace(/[\s  ]/g, "");
  if (s === "") return null;
  let negative = false;
  if (s.startsWith("(") && s.endsWith(")")) {
    negative = true;
    s = s.slice(1, -1);
  }
  if (s.startsWith("-") || s.startsWith("−")) {
    negative = !negative;
    s = s.slice(1);
  } else if (s.startsWith("+")) s = s.slice(1);
  else if (s.endsWith("-")) {
    negative = !negative;
    s = s.slice(0, -1);
  }
  if (!/^[0-9][0-9.,]*$/.test(s)) return null;
  const lastDot = s.lastIndexOf(".");
  const lastComma = s.lastIndexOf(",");
  let intPart: string;
  let decPart = "";
  if (lastDot >= 0 && lastComma >= 0) {
    const dec = lastDot > lastComma ? "." : ",";
    const thou = dec === "." ? "," : ".";
    const at = s.lastIndexOf(dec);
    intPart = s.slice(0, at);
    decPart = s.slice(at + 1);
    if (intPart.includes(dec) || !thousandsOk(intPart, thou)) return null;
    intPart = intPart.split(thou).join("");
  } else if (lastDot >= 0 || lastComma >= 0) {
    const sep = lastDot >= 0 ? "." : ",";
    const pieces = s.split(sep);
    if (pieces.length === 2 && pieces[1]!.length >= 1 && pieces[1]!.length <= 2) {
      intPart = pieces[0]!;
      decPart = pieces[1]!;
    } else if (pieces.length > 2 && thousandsOk(s, sep)) {
      intPart = pieces.join("");
    } else return null;
  } else intPart = s;
  if (!/^[0-9]+$/.test(intPart) || !/^[0-9]{0,2}$/.test(decPart)) return null;
  const cents = Number(intPart) * 100 + Number(decPart.padEnd(2, "0") || "0");
  if (!Number.isSafeInteger(cents)) return null;
  return negative ? -cents : cents;
}

/** « 1.234.567 » : premier groupe de 1 à 3 chiffres, puis groupes de 3 exactement. */
function thousandsOk(s: string, sep: string): boolean {
  const g = s.split(sep);
  return /^[0-9]{1,3}$/.test(g[0]!) && g.slice(1).every((x) => /^[0-9]{3}$/.test(x)) || (g.length === 1 && /^[0-9]+$/.test(s));
}

const pad = (n: number) => String(n).padStart(2, "0");

/** JJ/MM/AAAA, JJ-MM-AA, AAAA-MM-JJ, AAAAMMJJ (OFX, avec heure et fuseau éventuels) → AAAA-MM-JJ ; null si impossible. */
export function parseBankDate(text: string): string | null {
  const s = text.trim();
  let y: number;
  let m: number;
  let d: number;
  let r: RegExpExecArray | null;
  if ((r = /^(\d{4})-(\d{2})-(\d{2})(?:[T ].*)?$/.exec(s))) [y, m, d] = [Number(r[1]), Number(r[2]), Number(r[3])];
  else if ((r = /^(\d{4})(\d{2})(\d{2})(?:\d{2,6}(?:\.\d+)?)?(?:\[[^\]]*\])?$/.exec(s))) [y, m, d] = [Number(r[1]), Number(r[2]), Number(r[3])];
  else if ((r = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})$/.exec(s))) [d, m, y] = [Number(r[1]), Number(r[2]), r[3]!.length === 2 ? 2000 + Number(r[3]) : Number(r[3])];
  else return null;
  if (m < 1 || m > 12 || d < 1 || y < 2000 || y > 2100) return null;
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

/** Texte d'un fichier de banque : UTF-8 si valide (marque de début retirée), sinon Windows-1252 (fréquent en France). */
export function decodeBankFile(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}
