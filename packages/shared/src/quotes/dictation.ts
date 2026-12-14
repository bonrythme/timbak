import type { VatCategory } from "../catalog/schemas.js";
import { isWholeForUnit, type StockUnit } from "../stock/units.js";
import type { DictationResult } from "./dictation-schemas.js";
import { QUOTE_LIMITS } from "./limits.js";
import type { QuoteDraftInput, QuoteLineInput } from "./schemas.js";

/**
 * Dictée d'un devis (T2.2 étape 2, ADR-027) : le code, pas l'assistant, construit le brouillon. L'assistant ne donne
 * que des identifiants d'articles, des libellés, des quantités et des unités ; prix, unité et TVA viennent du catalogue.
 */
export interface DictationCatalogItem {
  id: string;
  label: string;
  unit: StockUnit;
  unitPriceCents: number;
  vatCategory: VatCategory;
}
export interface DictationClient {
  id: string;
  name: string;
  archived: boolean;
}

/** « 2,5 » → 2 500 millièmes ; zéro ou hors bornes → null. */
export function parseDictatedQty(qty: string): number | null {
  const m = /^(\d{1,9})(?:[.,](\d{1,3}))?$/.exec(qty.trim());
  if (!m) return null;
  const milli = Number(m[1]) * 1000 + Number((m[2] ?? "").padEnd(3, "0"));
  return milli >= QUOTE_LIMITS.minQtyMilli && milli <= QUOTE_LIMITS.maxQtyMilli ? milli : null;
}

/** Comparaison de noms : minuscules, sans accents, espaces réduits. */
export function normalizeName(s: string): string {
  return s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
}

// eslint-disable-next-line no-control-regex
const CONTROL_ONE_LINE = /[\u0000-\u001f\u007f-\u009f]/g;
// eslint-disable-next-line no-control-regex
const CONTROL_MULTILINE = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g;
const clean = (s: string, max: number, multiline = false) =>
  s
    .replace(/\r\n?/g, "\n")
    .replace(multiline ? CONTROL_MULTILINE : CONTROL_ONE_LINE, "")
    .trim()
    .slice(0, max)
    .trim();

export function buildDraftFromDictation(
  result: DictationResult,
  catalog: readonly DictationCatalogItem[],
  clients: readonly DictationClient[],
  defaults: { validityDays: number; depositBp: number | null },
): { draft: QuoteDraftInput; unmatchedLines: number; clientHeard: string | null } {
  const byId = new Map(catalog.map((c) => [c.id, c]));
  let unmatchedLines = 0;
  const lines: QuoteLineInput[] = result.lines.map((l) => {
    const item = l.catalogItemId ? byId.get(l.catalogItemId) : undefined;
    const unit = item?.unit ?? l.unit;
    const label = clean(item?.label ?? l.label, 200) || "Ligne dictée";
    const qty = parseDictatedQty(l.qty);
    if (item && qty !== null && isWholeForUnit(qty, unit)) {
      return { catalogItemId: item.id, label, unit, qtyMilli: qty, unitPriceCents: item.unitPriceCents, vatCategory: item.vatCategory };
    }
    unmatchedLines++;
    const qtyMilli = qty !== null && isWholeForUnit(qty, unit) ? qty : 1000;
    return { catalogItemId: null, label, unit, qtyMilli, unitPriceCents: 0, vatCategory: "NORMAL" };
  });

  const heard = result.clientName ? clean(result.clientName, 200) : "";
  const matches = heard ? clients.filter((c) => !c.archived && normalizeName(c.name) === normalizeName(heard)) : [];
  const clientId = matches.length === 1 ? matches[0]!.id : null;
  const site = result.site ? clean(result.site, 300, true) : "";
  const note = result.note ? clean(result.note, 1_000, true) : "";
  return {
    draft: { clientId, site: site || null, note: note || null, validityDays: defaults.validityDays, depositBp: defaults.depositBp, lines },
    unmatchedLines,
    clientHeard: clientId || !heard ? null : heard,
  };
}
