import { parseAmount, parseBankDate } from "./amounts.js";
import { cleanLabel, periodOf, type BankBalance, type BankPeriod, type ParseError, type ParsedLine } from "./types.js";

/*
 * Relevés OFX (T2.4 étape 2, ADR-031) : OFX 1 en SGML (balises souvent non fermées, fréquent en France) et OFX 2
 * en XML. Chaque opération porte l'identifiant de la banque (FITID) ; le solde vient de LEDGERBAL. Aucune dépendance.
 */

export interface OfxResult {
  lines: ParsedLine[];
  balance: BankBalance | null;
  period: BankPeriod | null;
  last4: string | null;
  errors: ParseError[];
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decode = (s: string) =>
  s.replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (all, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : all;
    }
    return ENTITIES[e.toLowerCase()] ?? all;
  });

/** Valeur d'une balise, fermée ou non : tout jusqu'à la balise suivante ou la fin de ligne. */
function field(block: string, tag: string): string | null {
  const m = new RegExp(`<${tag}>([^<\\r\\n]*)`, "i").exec(block);
  if (!m) return null;
  const v = decode(m[1]!).trim();
  return v === "" ? null : v;
}

export function parseOfx(text: string): OfxResult | { error: "PAS_UN_RELEVE" | "PLUSIEURS_COMPTES" } {
  if (!/<OFX>/i.test(text) || !/<(CC)?STMTRS>/i.test(text)) return { error: "PAS_UN_RELEVE" };
  const accounts = new Set([...text.matchAll(/<ACCTID>([^<\r\n]*)/gi)].map((m) => m[1]!.trim()));
  if (accounts.size > 1) return { error: "PLUSIEURS_COMPTES" };
  const digits = [...accounts][0]?.replace(/\D/g, "") ?? "";
  const last4 = digits.length >= 4 ? digits.slice(-4) : null;

  const lines: ParsedLine[] = [];
  const errors: ParseError[] = [];
  const blocks = text.match(/<STMTTRN>[\s\S]*?(?=<\/STMTTRN>|<STMTTRN>|<\/BANKTRANLIST>)/gi) ?? [];
  blocks.forEach((b, row) => {
    const on = parseBankDate(field(b, "DTPOSTED") ?? "");
    if (!on) return void errors.push({ row, reason: "DATE_ILLISIBLE" });
    const cents = parseAmount(field(b, "TRNAMT") ?? "");
    if (cents === null) return void errors.push({ row, reason: "MONTANT_ILLISIBLE" });
    if (cents === 0) return void errors.push({ row, reason: "MONTANT_NUL" });
    const name = field(b, "NAME") ?? "";
    const memo = field(b, "MEMO") ?? "";
    const label = memo && !name.includes(memo) ? `${name} ${memo}` : name || memo;
    lines.push({ operationOn: on, label: cleanLabel(label), amountCents: cents, bankRef: field(b, "FITID")?.slice(0, 120) ?? null });
  });

  const ledger = /<LEDGERBAL>[\s\S]*?(?=<\/LEDGERBAL>|<AVAILBAL>|<\/STMTRS>|$)/i.exec(text)?.[0] ?? "";
  const amt = parseAmount(field(ledger, "BALAMT") ?? "");
  const asOf = parseBankDate(field(ledger, "DTASOF") ?? "");
  const balance = amt !== null && asOf ? { cents: amt, on: asOf } : null;

  const start = parseBankDate(field(text, "DTSTART") ?? "");
  const end = parseBankDate(field(text, "DTEND") ?? "");
  const period = start && end && start <= end ? { start, end } : periodOf(lines);
  return { lines, balance, period, last4, errors };
}
