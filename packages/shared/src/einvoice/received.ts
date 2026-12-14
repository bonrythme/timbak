import { sirenValid } from "../invoices/identifiers.js";

/*
 * Lecture d'une facture fournisseur reçue (T2.4 étape 3a, ADR-032). Les données viennent du fournisseur par la
 * plateforme agréée : ce sont des données, jamais des instructions. Le code recopie et convertit, sans jamais
 * corriger ; ce qu'il ne peut pas conclure est marqué « montants à vérifier ». Aucune exception ne sort d'ici.
 */

export interface ReceivedVatLine {
  rateBp: number;
  baseCents: number;
  vatCents: number;
}

export interface ReceivedInvoiceFields {
  sellerName: string | null;
  sellerSiren: string | null;
  number: string | null;
  issueDate: string | null;
  dueDate: string | null;
  currency: string | null;
  isCreditNote: boolean;
  totalHtCents: number | null;
  totalVatCents: number | null;
  totalTtcCents: number | null;
  vat: ReceivedVatLine[];
  amountsToCheck: boolean;
}

/** Plafond d'un montant lu : 1 milliard d'euros (même borne que la base). */
const MAX_CENTS = 100_000_000_000;
const DECIMAL = /^-?\d{1,12}(\.\d{1,8})?$/;

/**
 * Texte décimal (point, sans exposant ni séparateur de milliers) → centimes exacts, ou `null`.
 * Les décimales au-delà de la 2e doivent être nulles : sinon le montant n'est pas un nombre de centimes.
 */
export function decimalToCents(text: string): number | null {
  if (typeof text !== "string" || !DECIMAL.test(text)) return null;
  const negative = text.startsWith("-");
  const [intPart, frac = ""] = (negative ? text.slice(1) : text).split(".");
  if (/[1-9]/.test(frac.slice(2))) return null;
  const cents = Number(intPart) * 100 + Number(frac.slice(0, 2).padEnd(2, "0"));
  if (!Number.isSafeInteger(cents) || cents > MAX_CENTS) return null;
  return negative ? -cents : cents;
}

/** Types de document « avoir » (UNTDID 1001) les plus courants. */
const CREDIT_NOTE_TYPES = new Set([381, 261, 396]);

const obj = (v: unknown): Record<string, unknown> | null => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

function cleanText(v: unknown, max: number): string | null {
  const s = str(v);
  if (s === null) return null;
  // eslint-disable-next-line no-control-regex
  const t = s.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim().slice(0, max);
  return t.length > 0 ? t : null;
}

function cleanDate(v: unknown): string | null {
  const s = str(v);
  if (s === null || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s ? s : null;
}

function sellerSiren(seller: Record<string, unknown> | null): string | null {
  if (!seller) return null;
  const legal = str(obj(seller["legal_registration_identifier"])?.["value"]);
  if (legal && sirenValid(legal)) return legal;
  const address = obj(seller["electronic_address"]);
  const value = str(address?.["value"]);
  if (str(address?.["scheme"]) === "0225" && value) {
    const head = value.slice(0, 9);
    if (/^\d{9}(_|$)/.test(value) && sirenValid(head)) return head;
  }
  return null;
}

const amount = (v: unknown): number | null => {
  const s = str(v) ?? str(obj(v)?.["value"]);
  return s === null ? null : decimalToCents(s);
};

/** Recopie les champs utiles du JSON EN 16931 de la plateforme. */
export function readReceivedInvoice(en: unknown): ReceivedInvoiceFields {
  const root = obj(en) ?? {};
  const seller = obj(root["seller"]);
  const totals = obj(root["totals"]);
  const typeCode = typeof root["type_code"] === "number" ? root["type_code"] : Number(str(root["type_code"]) ?? NaN);
  const isCreditNote = CREDIT_NOTE_TYPES.has(typeCode);
  const currency = cleanText(root["currency_code"], 3);

  let toCheck = currency !== "EUR" || totals === null;
  const ht = totals ? amount(totals["total_without_vat"]) : null;
  const ttc = totals ? amount(totals["total_with_vat"]) : null;
  const vatRaw = totals?.["total_vat_amount"];
  // Sans total de TVA (franchise, exonération) : TVA nulle.
  const vatTotal = totals ? (vatRaw === undefined || vatRaw === null ? 0 : amount(vatRaw)) : null;

  const vat: ReceivedVatLine[] = [];
  const breakdown = Array.isArray(root["vat_break_down"]) ? root["vat_break_down"] : null;
  if (breakdown === null) toCheck = true;
  for (const item of breakdown ?? []) {
    const b = obj(item);
    const rate = b ? (b["vat_category_rate"] === undefined ? 0 : amount(b["vat_category_rate"])) : null;
    const base = b ? amount(b["vat_category_taxable_amount"]) : null;
    const tax = b ? amount(b["vat_category_tax_amount"]) : null;
    if (rate === null || base === null || tax === null || rate < 0 || rate > 10_000) {
      toCheck = true;
      continue;
    }
    vat.push({ rateBp: rate, baseCents: base, vatCents: tax });
  }

  if (ht === null || ttc === null || vatTotal === null) toCheck = true;
  else {
    if (ht + vatTotal !== ttc) toCheck = true;
    if (breakdown !== null && vat.length > 0) {
      if (vat.reduce((s, l) => s + l.vatCents, 0) !== vatTotal) toCheck = true;
      if (vat.reduce((s, l) => s + l.baseCents, 0) !== ht) toCheck = true;
    }
  }

  // Autre devise que l'euro : les colonnes sont en centimes d'euro, aucun montant n'est gardé (« à vérifier »).
  const foreign = currency !== null && currency !== "EUR";
  // Avoir : montants rendus négatifs (s'ils ne le sont pas déjà).
  const sign = (c: number | null) => (c === null || foreign ? null : isCreditNote && c !== 0 ? -Math.abs(c) : c);
  return {
    sellerName: cleanText(seller?.["name"], 200),
    sellerSiren: sellerSiren(seller),
    number: cleanText(root["number"], 100),
    issueDate: cleanDate(root["issue_date"]),
    dueDate: cleanDate(root["payment_due_date"]),
    currency: currency && /^[A-Z]{3}$/.test(currency) ? currency : null,
    isCreditNote,
    totalHtCents: sign(ht),
    totalVatCents: sign(vatTotal === null || ht === null || ttc === null ? null : vatTotal),
    totalTtcCents: sign(ttc),
    vat: foreign ? [] : vat.map((l) => ({ rateBp: l.rateBp, baseCents: sign(l.baseCents)!, vatCents: sign(l.vatCents)! })),
    amountsToCheck: toCheck,
  };
}
