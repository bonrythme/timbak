import type { ReceivedInvoiceState } from "../einvoice/states.js";
import { applicableRates } from "../tax-rates/find-rate.js";
import type { TaxRate, Territory } from "../tax-rates/schemas.js";
import { countedAmount, type VatChoice } from "./amount.js";
import { COUNTED_CATEGORIES, DIRECT_CATEGORIES, type CountedCategory, type ExpenseCategory, type ExpenseSource, type ExpenseVatMode, type NotExpenseReason } from "./categories.js";
import { keywordSuggestion } from "./keywords.js";
import { linkCandidates, uniqueProposals, type LinkDoc } from "./links.js";
import { isGenericLabel, normalizeLabel } from "./normalize.js";

/*
 * T2.6 étape 2 (ADR-037) — registre « Mes frais » : factures reçues, sorties bancaires et frais saisis, une ligne par
 * frais, sans double compte. Tout est jugé à la lecture : facture refusée, lien, pointage dans Ma banque, TVA.
 */

export type BankMatchKind = "PAIEMENT_CREE" | "PAIEMENT_RELIE" | "RECETTE_SANS_FACTURE" | "URSSAF" | "TVA" | "IGNOREE";

export interface FactReceived {
  id: string;
  /** Date retenue : date de facture, sinon date de réception au fuseau du territoire. */
  on: string;
  dueOn: string | null;
  sellerName: string | null;
  sellerSiren: string | null;
  number: string | null;
  isCreditNote: boolean;
  state: ReceivedInvoiceState;
  htCents: number | null;
  vatCents: number | null;
  ttcCents: number | null;
  /** Montants sûrs, en euros. Sinon le dirigeant les saisit. */
  readable: boolean;
}
/** Sortie du relevé (montant positif), d'un import non retiré, avec son pointage vivant dans Ma banque. */
export interface FactOutflow {
  id: string;
  on: string;
  label: string;
  amountCents: number;
  matchKind: BankMatchKind | null;
}
export interface FactEntry {
  id: string;
  on: string;
  supplier: string;
  label: string | null;
  ttcCents: number;
}
export interface FactClassification {
  source: ExpenseSource;
  id: string;
  category: ExpenseCategory;
  notReason: NotExpenseReason | null;
  vatMode: ExpenseVatMode | null;
  vatRateBp: number | null;
  vatCents: number | null;
  amountTtcCents: number | null;
  amountHtCents: number | null;
  suggestedBy: "FOURNISSEUR" | "MOTS" | "AUCUN";
}
export interface FactLink {
  bankLineId: string;
  /** `RECUE:<id>` ou `SAISIE:<id>`. */
  docKey: string;
}
/** Fiche déjà faite par le dirigeant (toutes périodes), pour proposer « comme la dernière fois ». */
export interface FactMemory {
  siren: string | null;
  /** Libellé bancaire, nom du fournisseur ou fournisseur saisi, brut. */
  name: string;
  category: ExpenseCategory;
  notReason: NotExpenseReason | null;
  vatMode: ExpenseVatMode | null;
  vatRateBp: number | null;
  vatCents: number | null;
  updatedAt: string;
}
export interface ExpenseFacts {
  received: FactReceived[];
  outflows: FactOutflow[];
  entries: FactEntry[];
  classifications: FactClassification[];
  links: FactLink[];
  memory: FactMemory[];
}
export interface RegisterOptions {
  chargesVat: boolean;
  isMicro: boolean;
  territory: Territory;
  rates: readonly TaxRate[];
}

export interface Suggestion {
  category: ExpenseCategory;
  notReason: NotExpenseReason | null;
  by: "FOURNISSEUR" | "MOTS";
  /** Peut être validée en bloc : même fournisseur, TVA recopiable, aucun lien en attente. */
  safe: boolean;
  vat: VatChoice | null;
}
export type RowStatus = "A_CLASSER" | "CLASSE" | "PAS_UN_FRAIS" | "AUTO";
export interface ExpenseRow {
  key: string;
  source: ExpenseSource;
  id: string;
  on: string;
  supplier: string | null;
  label: string;
  number: string | null;
  /** TTC lu ou payé, signé (avoir négatif) ; vide pour une facture illisible. */
  ttcCents: number | null;
  isCreditNote: boolean;
  receivedState: ReceivedInvoiceState | null;
  status: RowStatus;
  autoReason: "COTISATIONS_TVA" | "VENTES" | null;
  category: ExpenseCategory | null;
  notReason: NotExpenseReason | null;
  vat: VatChoice | null;
  countedCents: number | null;
  vatUnknown: boolean;
  needsAmounts: boolean;
  linkedBankLineId: string | null;
  /** Sortie non classée proposée au lien : clé du document qu'elle semble payer (montrée sous lui s'il est à classer). */
  underDoc?: string | null;
  /** Date de la sortie reliée (pour « Signaler qu'elle est payée le … »). */
  linkedBankOn?: string | null;
  linkProposal: { bankLineId: string; on: string; label: string; amountCents: number } | null;
  suggestion: Suggestion | null;
}

/** Taux de TVA (positifs) en vigueur à une date sur le territoire, du plus haut au plus bas. */
export function vatRatesAt(rates: readonly TaxRate[], territory: Territory, date: string): number[] {
  const set = new Set(applicableRates(rates, territory, date).filter((r) => r.tax === "TVA" && (r.rateBp ?? 0) > 0).map((r) => r.rateBp!));
  return [...set].sort((a, b) => b - a);
}

function suggest(
  target: { source: ExpenseSource; on: string; siren: string | null; name: string; pendingLink: boolean; needsAmounts: boolean },
  memory: readonly FactMemory[],
  o: RegisterOptions,
): Suggestion | null {
  const norm = normalizeLabel(target.name);
  const latest = [...memory]
    .filter((m) => (target.siren !== null && m.siren === target.siren) || (norm !== "" && normalizeLabel(m.name) === norm))
    .sort((a, b) => (a.siren === target.siren && target.siren !== null ? 0 : 1) - (b.siren === target.siren && target.siren !== null ? 0 : 1) || (b.updatedAt > a.updatedAt ? 1 : b.updatedAt < a.updatedAt ? -1 : 0))[0];
  if (!latest) {
    const k = keywordSuggestion(norm, o.isMicro);
    return k ? { ...k, by: "MOTS", safe: false, vat: null } : null;
  }
  const base = { category: latest.category, notReason: latest.notReason, by: "FOURNISSEUR" as const };
  // Revue I3 : rapprochement sur un libellé générique (« CHEQUE », « RETRAIT DAB ») : catégorie seule, jamais sûre.
  const bySiren = target.siren !== null && latest.siren === target.siren;
  if (!bySiren && isGenericLabel(norm)) return { ...base, safe: false, vat: null };
  const blocked = target.pendingLink || target.needsAmounts;
  if (latest.category === "PAS_UN_FRAIS" || !o.chargesVat) return { ...base, safe: !blocked, vat: null };
  if (target.source === "RECUE") {
    const mode: ExpenseVatMode = latest.vatMode === "NON_RECUPERABLE" ? "NON_RECUPERABLE" : "FACTURE";
    return { ...base, safe: !blocked, vat: { mode, rateBp: null, cents: null } };
  }
  // Ajustement de Nicolas (15/12) : jamais de TVA en centimes d'un autre ticket, ni d'une TVA inconnue ; un taux
  // seulement s'il est encore en vigueur à la date du nouveau frais.
  if (latest.vatMode === "TAUX" && latest.vatRateBp !== null && vatRatesAt(o.rates, o.territory, target.on).includes(latest.vatRateBp)) {
    return { ...base, safe: !blocked, vat: { mode: "TAUX", rateBp: latest.vatRateBp, cents: null } };
  }
  if (latest.vatMode === "SANS_TVA" || latest.vatMode === "NON_RECUPERABLE") return { ...base, safe: !blocked, vat: { mode: latest.vatMode, rateBp: null, cents: null } };
  return { ...base, safe: false, vat: null };
}

const byKey = (a: ExpenseRow, b: ExpenseRow) => (a.on < b.on ? -1 : a.on > b.on ? 1 : a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

export function expenseRows(f: ExpenseFacts, o: RegisterOptions): ExpenseRow[] {
  const fiche = new Map(f.classifications.map((c) => [`${c.source}:${c.id}`, c]));
  const received = f.received.filter((r) => r.state !== "REFUSEE");
  const known = new Set([...received.map((r) => `RECUE:${r.id}`), ...f.entries.map((e) => `SAISIE:${e.id}`)]);
  const refused = new Set(f.received.filter((r) => r.state === "REFUSEE").map((r) => `RECUE:${r.id}`));
  // Lien vivant : document présent et non refusé ; un document absent des faits (hors fenêtre) garde le lien.
  const liveLinks = f.links.filter((l) => !refused.has(l.docKey));
  const linkedLine = new Map(liveLinks.map((l) => [l.bankLineId, l.docKey]));
  const linkedDoc = new Map(liveLinks.filter((l) => known.has(l.docKey)).map((l) => [l.docKey, l.bankLineId]));

  const auto = (m: BankMatchKind | null): "COTISATIONS_TVA" | "VENTES" | null =>
    m === "URSSAF" || m === "TVA" ? "COTISATIONS_TVA" : m === "PAIEMENT_CREE" || m === "PAIEMENT_RELIE" || m === "RECETTE_SANS_FACTURE" ? "VENTES" : null;
  const freeOutflows = f.outflows.filter((l) => !linkedLine.has(l.id) && auto(l.matchKind) === null);
  const docs: LinkDoc[] = [
    ...received.filter((r) => !linkedDoc.has(`RECUE:${r.id}`) && r.ttcCents !== null).map((r) => ({ key: `RECUE:${r.id}`, kind: "RECUE" as const, on: r.on, dueOn: r.dueOn, ttcCents: r.ttcCents!, isCreditNote: r.isCreditNote })),
    ...f.entries.filter((e) => !linkedDoc.has(`SAISIE:${e.id}`)).map((e) => ({ key: `SAISIE:${e.id}`, kind: "SAISIE" as const, on: e.on, dueOn: null, ttcCents: e.ttcCents, isCreditNote: false })),
  ];
  const proposals = uniqueProposals(freeOutflows, docs);
  const proposalFor = new Map<string, FactOutflow>();
  for (const [lineId, docKey] of proposals) proposalFor.set(docKey, f.outflows.find((l) => l.id === lineId)!);
  // Revue I1 : la sortie proposée n'est plus retirée ; elle se range sous son document tant que celui-ci est à classer.
  const underDocOf = new Map([...proposals].filter(([id]) => !fiche.has(`BANQUE:${id}`)));
  // Revue I2 : une sortie ou un document qui a au moins un candidat de lien n'est jamais une proposition sûre.
  const candidateLines = new Set<string>();
  const candidateDocs = new Set<string>();
  for (const l of freeOutflows) {
    const c = linkCandidates(l, docs);
    if (c.length > 0) candidateLines.add(l.id);
    for (const d of c) candidateDocs.add(d.key);
  }

  const row = (
    key: string,
    source: ExpenseSource,
    id: string,
    base: { on: string; supplier: string | null; label: string; number: string | null; ttcCents: number | null; isCreditNote: boolean; receivedState: ReceivedInvoiceState | null; htCents: number | null; siren: string | null; readable: boolean },
    autoReason: ExpenseRow["autoReason"] = null,
  ): ExpenseRow => {
    const c = fiche.get(key);
    const needsAmounts = source === "RECUE" && !base.readable && !(c && c.amountTtcCents !== null);
    const prop = proposalFor.get(key);
    const linkProposal = prop ? { bankLineId: prop.id, on: prop.on, label: prop.label, amountCents: prop.amountCents } : null;
    const signedTtc = base.ttcCents === null ? null : (base.isCreditNote ? -1 : 1) * Math.abs(base.ttcCents);
    const common = {
      key, source, id, on: base.on, supplier: base.supplier, label: base.label, number: base.number, ttcCents: signedTtc, isCreditNote: base.isCreditNote,
      receivedState: base.receivedState, needsAmounts, linkedBankLineId: linkedDoc.get(key) ?? null, linkProposal,
      underDoc: source === "BANQUE" ? (underDocOf.get(id) ?? null) : null,
      linkedBankOn: linkedDoc.has(key) ? (f.outflows.find((l) => l.id === linkedDoc.get(key))?.on ?? null) : null,
    };
    if (autoReason) return { ...common, status: "AUTO", autoReason, category: null, notReason: null, vat: null, countedCents: null, vatUnknown: false, suggestion: null };
    if (!c || needsAmounts) {
      const suggestion = suggest({ source, on: base.on, siren: base.siren, name: base.supplier ?? base.label, pendingLink: linkProposal !== null || candidateDocs.has(key) || (source === "BANQUE" && candidateLines.has(id)), needsAmounts }, f.memory, o);
      return { ...common, status: "A_CLASSER", autoReason: null, category: c?.category ?? null, notReason: c?.notReason ?? null, vat: null, countedCents: null, vatUnknown: false, suggestion };
    }
    const vat: VatChoice = { mode: c.vatMode, rateBp: c.vatRateBp, cents: c.vatCents };
    if (c.category === "PAS_UN_FRAIS") return { ...common, status: "PAS_UN_FRAIS", autoReason: null, category: c.category, notReason: c.notReason, vat, countedCents: null, vatUnknown: false, suggestion: null };
    const amount = countedAmount(
      {
        source, ttcCents: base.ttcCents, invoiceHtCents: base.htCents, isCreditNote: base.isCreditNote,
        override: c.amountTtcCents !== null ? { ttcCents: c.amountTtcCents, htCents: c.amountHtCents } : null, vat,
      },
      o.chargesVat,
    );
    return { ...common, status: "CLASSE", autoReason: null, category: c.category, notReason: null, vat, countedCents: amount?.cents ?? null, vatUnknown: amount?.vatUnknown ?? false, suggestion: null };
  };

  const rows: ExpenseRow[] = [];
  for (const r of received) {
    const name = r.sellerName ?? "Fournisseur";
    rows.push(row(`RECUE:${r.id}`, "RECUE", r.id, { on: r.on, supplier: name, label: r.number ? `Facture n° ${r.number}` : "Facture reçue", number: r.number, ttcCents: r.readable ? r.ttcCents : null, isCreditNote: r.isCreditNote, receivedState: r.state, htCents: r.readable ? r.htCents : null, siren: r.sellerSiren, readable: r.readable && r.ttcCents !== null }));
  }
  for (const e of f.entries) {
    rows.push(row(`SAISIE:${e.id}`, "SAISIE", e.id, { on: e.on, supplier: e.supplier, label: e.label ?? e.supplier, number: null, ttcCents: e.ttcCents, isCreditNote: false, receivedState: null, htCents: null, siren: null, readable: true }));
  }
  for (const l of f.outflows) {
    if (linkedLine.has(l.id)) continue;
    rows.push(row(`BANQUE:${l.id}`, "BANQUE", l.id, { on: l.on, supplier: null, label: l.label, number: null, ttcCents: l.amountCents, isCreditNote: false, receivedState: null, htCents: null, siren: null, readable: true }, auto(l.matchKind)));
  }
  return rows.sort(byKey);
}

export interface ExpenseSummary {
  byCategory: Map<CountedCategory, number>;
  directCents: number;
  totalCents: number;
  toClassify: { count: number; cents: number };
  vatUnknownCents: number;
}

export function summarizeExpenses(rows: readonly ExpenseRow[], p: { start: string; end: string }): ExpenseSummary {
  const byCategory = new Map<CountedCategory, number>();
  let total = 0;
  let unknown = 0;
  let count = 0;
  let cents = 0;
  // Une sortie rangée sous un document encore à classer n'est comptée qu'une fois dans le rappel (par le document).
  const docsToClassify = new Set(rows.filter((r) => r.status === "A_CLASSER" && r.source !== "BANQUE").map((r) => r.key));
  for (const r of rows) {
    if (r.on < p.start || r.on > p.end) continue;
    if (r.status === "A_CLASSER" && !(r.underDoc && docsToClassify.has(r.underDoc))) {
      count++;
      cents += r.ttcCents ?? 0;
    }
    if (r.status !== "CLASSE" || r.countedCents === null || r.category === null || r.category === "PAS_UN_FRAIS") continue;
    byCategory.set(r.category, (byCategory.get(r.category) ?? 0) + r.countedCents);
    total += r.countedCents;
    if (r.vatUnknown) unknown += r.countedCents;
  }
  const ordered = new Map(COUNTED_CATEGORIES.filter((c) => byCategory.has(c)).map((c) => [c, byCategory.get(c)!]));
  return {
    byCategory: ordered,
    directCents: DIRECT_CATEGORIES.reduce((s, c) => s + (ordered.get(c) ?? 0), 0),
    totalCents: total,
    toClassify: { count, cents },
    vatUnknownCents: unknown,
  };
}
