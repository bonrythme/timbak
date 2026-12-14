import { parseAmount, parseBankDate } from "./amounts.js";
import { cleanLabel, periodOf, type BankBalance, type BankPeriod, type ParseError, type ParsedLine } from "./types.js";

/*
 * Relevés CSV (T2.4 étape 2, ADR-031). Chaque banque a ses colonnes : Timbak les devine, le dirigeant les corrige
 * une fois, et ces réglages sont retenus pour le compte. Aucun appel à l'IA.
 */

export interface CsvMapping {
  /** Ligne des titres (à partir de 0) : les données commencent juste après. */
  headerRow: number;
  date: number;
  label: number;
  amount: { kind: "SIGNED"; col: number } | { kind: "SPLIT"; debit: number; credit: number };
  balance: number | null;
}

export interface CsvResult {
  separator: string;
  rows: string[][];
  mapping: CsvMapping | null;
  /** Titres et premières lignes, pour régler les colonnes. */
  preview: string[][];
  lines: ParsedLine[];
  balance: BankBalance | null;
  period: BankPeriod | null;
  errors: ParseError[];
}

/** Découpe un CSV : guillemets, guillemets doublés, retours à la ligne dans un champ, fins de ligne CRLF ou LF. */
export function splitCsv(text: string, sep: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"' && field === "") quoted = true;
    else if (c === sep) {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/** Séparateur le plus présent sur les premières lignes (hors guillemets) : `;`, `,` ou tabulation. */
export function detectSeparator(text: string): string {
  const lines = text.split(/\r?\n/).slice(0, 30);
  let best = ";";
  let bestScore = -1;
  for (const sep of [";", ",", "\t"]) {
    let withSep = 0;
    let total = 0;
    for (const l of lines) {
      const n = l.replace(/"[^"]*"/g, "").split(sep).length - 1;
      if (n > 0) withSep++;
      total += n;
    }
    const score = withSep * 1000 + total;
    if (score > bestScore) {
      best = sep;
      bestScore = score;
    }
  }
  return best;
}

const norm = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .trim();

/** Devine la ligne des titres et les colonnes ; null si rien de sûr (le dirigeant choisira). */
export function guessMapping(rows: readonly string[][]): CsvMapping | null {
  for (let r = 0; r < Math.min(rows.length, 30); r++) {
    const cells = rows[r]!.map(norm);
    const find = (test: (c: string) => boolean) => cells.findIndex(test);
    const dates = cells.map((c, i) => (c.startsWith("date") ? i : -1)).filter((i) => i >= 0);
    const date = dates.find((i) => !cells[i]!.includes("val")) ?? dates[0] ?? -1;
    let label = find((c) => /libell|^label$|description|intitul|motif|^operation$/.test(c));
    if (label < 0) label = find((c) => /contrepartie|tiers|beneficiaire/.test(c));
    const amount = find((c) => /^montant|^amount/.test(c));
    const debit = find((c) => c.startsWith("debit"));
    const credit = find((c) => c.startsWith("credit"));
    const balance = find((c) => /solde|balance/.test(c));
    if (date < 0 || label < 0) continue;
    if (amount >= 0) return { headerRow: r, date, label, amount: { kind: "SIGNED", col: amount }, balance: balance >= 0 ? balance : null };
    if (debit >= 0 && credit >= 0) return { headerRow: r, date, label, amount: { kind: "SPLIT", debit, credit }, balance: balance >= 0 ? balance : null };
  }
  return null;
}

const blank = (s: string | undefined) => s === undefined || s.trim() === "";

export function parseCsv(text: string, given: CsvMapping | null): CsvResult {
  const separator = detectSeparator(text);
  const rows = splitCsv(text, separator);
  const mapping = given ?? guessMapping(rows);
  const preview = rows.slice(mapping?.headerRow ?? 0, (mapping?.headerRow ?? 0) + 6);
  const lines: ParsedLine[] = [];
  const errors: ParseError[] = [];
  const balances: { on: string; cents: number }[] = [];
  if (mapping) {
    for (let r = mapping.headerRow + 1; r < rows.length; r++) {
      const row = rows[r]!;
      if (row.every((c) => blank(c))) continue;
      const on = parseBankDate(row[mapping.date] ?? "");
      if (!on) {
        errors.push({ row: r, reason: "DATE_ILLISIBLE" });
        continue;
      }
      let cents: number | null;
      if (mapping.amount.kind === "SIGNED") cents = parseAmount(row[mapping.amount.col] ?? "");
      else {
        const d = row[mapping.amount.debit];
        const c = row[mapping.amount.credit];
        const dv = blank(d) ? 0 : parseAmount(d!);
        const cv = blank(c) ? 0 : parseAmount(c!);
        cents = dv === null || cv === null || (blank(d) && blank(c)) ? null : Math.abs(cv) - Math.abs(dv);
      }
      if (cents === null) {
        errors.push({ row: r, reason: "MONTANT_ILLISIBLE" });
        continue;
      }
      if (cents === 0) {
        errors.push({ row: r, reason: "MONTANT_NUL" });
        continue;
      }
      lines.push({ operationOn: on, label: cleanLabel(row[mapping.label] ?? ""), amountCents: cents, bankRef: null });
      if (mapping.balance !== null && !blank(row[mapping.balance])) {
        const b = parseAmount(row[mapping.balance]!);
        if (b !== null) balances.push({ on, cents: b });
      }
    }
  }
  return { separator, rows, mapping, preview, lines, balance: latestBalance(balances), period: periodOf(lines), errors };
}

/** Solde de l'opération la plus récente ; à date égale, celui de la ligne la plus récente dans l'ordre du fichier. */
function latestBalance(list: readonly { on: string; cents: number }[]): BankBalance | null {
  if (list.length === 0) return null;
  const descending = list[0]!.on > list[list.length - 1]!.on;
  let best = list[0]!;
  for (const b of list) {
    if (b.on > best.on || (b.on === best.on && !descending)) best = b;
  }
  return { cents: best.cents, on: best.on };
}
