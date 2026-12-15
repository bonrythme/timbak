import {
  addDays,
  expenseRows,
  localDate,
  summarizeExpenses,
  taxRateSchema,
  vatRatesAt,
  type AnalyticsPeriod,
  type BankMatchKind,
  type ClassifyInput,
  type EntryInput,
  type ExpenseFacts,
  type ExpenseRegisterDto,
  type ExpenseRow,
  type ExpenseRowDto,
  type ExpenseSource,
  type ExpenseVatMode,
  type LinkInput,
  type RegisterOptions,
} from "@timbak/shared";
import { and, desc, eq, gte, inArray, isNull, lte, or, sql } from "drizzle-orm";
import type { Tx } from "./org-context.js";
import { bankImports, bankLines, expenseClassifications, expenseEntries, expenseLinks, organizationTaxSettings, receivedInvoices, taxRates } from "./schema/index.js";

/*
 * T2.6 étape 2 (ADR-037) — Mes frais : lecture des faits, classement, saisie, liens. Dans le contexte de l'entreprise
 * (RLS, dirigeant seul). Le relevé et les factures reçues ne sont que lus. Les montants comptés sont recalculés à la
 * lecture par `packages/shared/src/expenses/`.
 */

const ORG = sql`nullif(current_setting('app.org_id', true), '')::uuid`;
const lineAlive = sql`NOT EXISTS (SELECT 1 FROM bank_imports w WHERE w.cancels_import_id = ${bankLines.importId})`;
/** Marge autour de la période pour les propositions de lien (échéance + 60 jours). */
const LINK_MARGIN_DAYS = 120;
const MEMORY_LIMIT = 2_000;

export async function expenseOptions(tx: Tx): Promise<RegisterOptions> {
  const [s] = await tx.select().from(organizationTaxSettings).orderBy(desc(organizationTaxSettings.confirmedAt)).limit(1);
  const territory = s?.territory ?? "FR_METRO";
  const rows = await tx.select().from(taxRates).where(eq(taxRates.territory, territory));
  const rates = rows.map((r) =>
    taxRateSchema.parse({ tax: r.tax, territory: r.territory, activityType: r.activityType, period: r.period, effectiveFrom: r.effectiveFrom, rateBp: r.rateBp, label: r.label, sourceUrl: r.sourceUrl, verifiedOn: r.verifiedOn }),
  );
  return { chargesVat: s?.chargesVat === "YES", isMicro: s?.isMicro ?? false, territory, rates };
}

/** Pointage vivant d'une opération dans Ma banque (le plus récent). */
const liveMatchKind = sql<BankMatchKind | null>`(SELECT m.kind FROM bank_matches m WHERE m.line_id = ${bankLines.id} AND m.cancels_match_id IS NULL
  AND NOT EXISTS (SELECT 1 FROM bank_matches c WHERE c.cancels_match_id = m.id) ORDER BY m.created_at DESC LIMIT 1)`;

const readable = (r: { amountsToCheck: boolean; currency: string | null; totalTtcCents: number | null; totalHtCents: number | null }) =>
  !r.amountsToCheck && (r.currency === null || r.currency === "EUR") && r.totalTtcCents !== null && r.totalHtCents !== null;

/** Faits des frais dont la date est entre `from` et `to` (dates locales), plus les liens et la mémoire des fiches. */
export async function loadExpenseFacts(tx: Tx, from: string, to: string, territory: RegisterOptions["territory"]): Promise<ExpenseFacts> {
  // Date d'une facture reçue : date de facture, sinon réception au fuseau du territoire (marge d'un jour, filtrée après).
  const recRows = await tx
    .select()
    .from(receivedInvoices)
    .where(
      or(
        and(sql`${receivedInvoices.issueDate} IS NOT NULL`, gte(receivedInvoices.issueDate, from), lte(receivedInvoices.issueDate, to)),
        and(isNull(receivedInvoices.issueDate), sql`${receivedInvoices.receivedAt} >= ${addDays(from, -1)}::date`, sql`${receivedInvoices.receivedAt} < ${addDays(to, 2)}::date`),
      ),
    );
  const received = recRows
    .map((r) => ({
      id: r.id,
      on: r.issueDate ?? localDate(r.receivedAt, territory),
      dueOn: r.dueDate,
      sellerName: r.sellerName,
      sellerSiren: r.sellerSiren,
      number: r.number,
      isCreditNote: r.isCreditNote,
      state: r.state,
      htCents: r.totalHtCents,
      vatCents: r.totalVatCents,
      ttcCents: r.totalTtcCents,
      readable: readable(r),
    }))
    .filter((r) => r.on >= from && r.on <= to);

  const outRows = await tx
    .select({ id: bankLines.id, on: bankLines.operationOn, label: bankLines.label, amountCents: bankLines.amountCents, matchKind: liveMatchKind })
    .from(bankLines)
    .where(and(sql`${bankLines.amountCents} < 0`, gte(bankLines.operationOn, from), lte(bankLines.operationOn, to), lineAlive));
  const outflows = outRows.map((l) => ({ id: l.id, on: l.on, label: l.label, amountCents: -l.amountCents, matchKind: l.matchKind }));

  const entRows = await tx
    .select()
    .from(expenseEntries)
    .where(and(isNull(expenseEntries.deletedAt), gte(expenseEntries.spentOn, from), lte(expenseEntries.spentOn, to)));
  const entries = entRows.map((e) => ({ id: e.id, on: e.spentOn, supplier: e.supplier, label: e.label, ttcCents: e.amountTtcCents }));

  const ids = { rec: received.map((r) => r.id), out: outflows.map((o) => o.id), ent: entries.map((e) => e.id) };
  const cls = await tx
    .select()
    .from(expenseClassifications)
    .where(
      or(
        ids.rec.length ? inArray(expenseClassifications.receivedInvoiceId, ids.rec) : sql`false`,
        ids.out.length ? inArray(expenseClassifications.bankLineId, ids.out) : sql`false`,
        ids.ent.length ? inArray(expenseClassifications.expenseEntryId, ids.ent) : sql`false`,
      ),
    );
  const classifications = cls.map((c) => ({
    source: c.source,
    id: (c.receivedInvoiceId ?? c.bankLineId ?? c.expenseEntryId)!,
    category: c.category,
    notReason: c.notExpenseReason,
    vatMode: c.vatMode,
    vatRateBp: c.vatRateBp,
    vatCents: c.vatCents,
    amountTtcCents: c.amountTtcCents,
    amountHtCents: c.amountHtCents,
    suggestedBy: c.suggestedBy,
  }));

  // Liens des sorties et documents chargés ; l'état du document dit si le lien vit encore (facture refusée : non).
  const lk = await tx
    .select({ bankLineId: expenseLinks.bankLineId, receivedInvoiceId: expenseLinks.receivedInvoiceId, expenseEntryId: expenseLinks.expenseEntryId, state: receivedInvoices.state })
    .from(expenseLinks)
    .leftJoin(receivedInvoices, eq(receivedInvoices.id, expenseLinks.receivedInvoiceId))
    .where(
      or(
        ids.out.length ? inArray(expenseLinks.bankLineId, ids.out) : sql`false`,
        ids.rec.length ? inArray(expenseLinks.receivedInvoiceId, ids.rec) : sql`false`,
        ids.ent.length ? inArray(expenseLinks.expenseEntryId, ids.ent) : sql`false`,
      ),
    );
  const knownRec = new Set(ids.rec);
  for (const l of lk) {
    // Facture refusée hors de la fenêtre : on la fait connaître pour que le lien soit ignoré.
    if (l.receivedInvoiceId && l.state === "REFUSEE" && !knownRec.has(l.receivedInvoiceId)) {
      received.push({ id: l.receivedInvoiceId, on: "0001-01-01", dueOn: null, sellerName: null, sellerSiren: null, number: null, isCreditNote: false, state: "REFUSEE", htCents: null, vatCents: null, ttcCents: null, readable: false });
      knownRec.add(l.receivedInvoiceId);
    }
  }
  const links = lk.map((l) => ({ bankLineId: l.bankLineId, docKey: l.receivedInvoiceId ? `RECUE:${l.receivedInvoiceId}` : `SAISIE:${l.expenseEntryId}` }));

  const memRows = await tx
    .select({
      siren: receivedInvoices.sellerSiren,
      seller: receivedInvoices.sellerName,
      bankLabel: bankLines.label,
      supplier: expenseEntries.supplier,
      category: expenseClassifications.category,
      notReason: expenseClassifications.notExpenseReason,
      vatMode: expenseClassifications.vatMode,
      vatRateBp: expenseClassifications.vatRateBp,
      vatCents: expenseClassifications.vatCents,
      updatedAt: expenseClassifications.updatedAt,
    })
    .from(expenseClassifications)
    .leftJoin(receivedInvoices, eq(receivedInvoices.id, expenseClassifications.receivedInvoiceId))
    .leftJoin(bankLines, eq(bankLines.id, expenseClassifications.bankLineId))
    .leftJoin(expenseEntries, eq(expenseEntries.id, expenseClassifications.expenseEntryId))
    .orderBy(desc(expenseClassifications.updatedAt))
    .limit(MEMORY_LIMIT);
  const memory = memRows.map((m) => ({
    siren: m.siren,
    name: m.seller ?? m.bankLabel ?? m.supplier ?? "",
    category: m.category,
    notReason: m.notReason,
    vatMode: m.vatMode,
    vatRateBp: m.vatRateBp,
    vatCents: m.vatCents,
    updatedAt: m.updatedAt.toISOString(),
  }));

  return { received, outflows, entries, classifications, links, memory };
}

/** Registre d'une période (et ses voisins pour les propositions de lien). */
export async function getExpenseRegister(tx: Tx, p: AnalyticsPeriod): Promise<ExpenseRegisterDto> {
  const o = await expenseOptions(tx);
  const facts = await loadExpenseFacts(tx, addDays(p.start, -LINK_MARGIN_DAYS), addDays(p.end, LINK_MARGIN_DAYS), o.territory);
  const all = expenseRows(facts, o);
  const rows: ExpenseRowDto[] = all
    .filter((r) => r.on >= p.start && r.on <= p.end)
    .map((r) => ({ ...r, linkedBankOn: r.linkedBankOn ?? null, underDoc: r.underDoc ?? null, vatRates: o.chargesVat && r.source !== "RECUE" ? vatRatesAt(o.rates, o.territory, r.on) : [] }));
  const s = summarizeExpenses(all, p);
  return {
    period: { kind: p.kind, start: p.start, end: p.end },
    profile: { chargesVat: o.chargesVat, isMicro: o.isMicro, vatRates: o.chargesVat ? vatRatesAt(o.rates, o.territory, p.end) : [] },
    rows,
    summary: { byCategory: [...s.byCategory].map(([category, cents]) => ({ category, cents })), directCents: s.directCents, totalCents: s.totalCents, toClassify: s.toClassify, vatUnknownCents: s.vatUnknownCents },
  };
}

/** Lignes de frais pour l'analyse d'activité (fenêtre élargie pour les propositions de lien) et présence d'une source. */
export async function loadExpenseRowsForAnalytics(tx: Tx, from: string, to: string): Promise<{ rows: ExpenseRow[]; hasSources: boolean }> {
  const o = await expenseOptions(tx);
  const facts = await loadExpenseFacts(tx, addDays(from, -LINK_MARGIN_DAYS), addDays(to, LINK_MARGIN_DAYS), o.territory);
  const rows = expenseRows(facts, o).filter((r) => r.on >= from && r.on <= to);
  if (rows.length > 0) return { rows, hasSources: true };
  const [a] = await tx.select({ id: bankImports.id }).from(bankImports).limit(1);
  const [b] = a ? [a] : await tx.select({ id: receivedInvoices.id }).from(receivedInvoices).limit(1);
  const [c] = a || b ? [a ?? b] : await tx.select({ id: expenseEntries.id }).from(expenseEntries).where(isNull(expenseEntries.deletedAt)).limit(1);
  return { rows, hasSources: Boolean(a || b || c) };
}

// ---------------------------------------------------------------- Classement

export type ClassifyError =
  | "INTROUVABLE"
  | "DEJA_POINTEE"
  | "TVA_REQUISE"
  | "TVA_INVALIDE"
  | "TAUX_INCONNU"
  | "MONTANTS_REQUIS"
  | "MONTANTS_INTERDITS";

interface SourceFacts {
  on: string;
  ttcCents: number | null;
  readable: boolean;
}

async function sourceFacts(tx: Tx, source: ExpenseSource, id: string, territory: RegisterOptions["territory"]): Promise<SourceFacts | "INTROUVABLE" | "DEJA_POINTEE"> {
  if (source === "RECUE") {
    const [r] = await tx.select().from(receivedInvoices).where(eq(receivedInvoices.id, id));
    if (!r || r.state === "REFUSEE") return "INTROUVABLE";
    return { on: r.issueDate ?? localDate(r.receivedAt, territory), ttcCents: r.totalTtcCents, readable: readable(r) };
  }
  if (source === "BANQUE") {
    const [l] = await tx.select({ on: bankLines.operationOn, amountCents: bankLines.amountCents, matchKind: liveMatchKind }).from(bankLines).where(and(eq(bankLines.id, id), lineAlive));
    if (!l || l.amountCents >= 0) return "INTROUVABLE";
    if (l.matchKind !== null && l.matchKind !== "IGNOREE") return "DEJA_POINTEE";
    return { on: l.on, ttcCents: -l.amountCents, readable: true };
  }
  const [e] = await tx.select().from(expenseEntries).where(and(eq(expenseEntries.id, id), isNull(expenseEntries.deletedAt)));
  if (!e) return "INTROUVABLE";
  return { on: e.spentOn, ttcCents: e.amountTtcCents, readable: true };
}

/** Contrôle d'une fiche ; renvoie les colonnes à écrire. Aucun taux ni montant n'est deviné. */
interface FicheValues {
  category: ClassifyInput["category"];
  notExpenseReason: ClassifyInput["notReason"];
  vatMode: ExpenseVatMode | null;
  vatRateBp: number | null;
  vatCents: number | null;
  amountTtcCents: number | null;
  amountHtCents: number | null;
  suggestedBy: ClassifyInput["suggestedBy"];
}

function checkClassification(source: ExpenseSource, s: SourceFacts, c: ClassifyInput, o: RegisterOptions): { error: ClassifyError } | { values: FicheValues } {
  const notExpense = c.category === "PAS_UN_FRAIS";
  if (c.amounts && (source !== "RECUE" || s.readable)) return { error: "MONTANTS_INTERDITS" };
  if (!notExpense && source === "RECUE" && !s.readable && !c.amounts) return { error: "MONTANTS_REQUIS" };
  let vat: { vatMode: ExpenseVatMode; vatRateBp: number | null; vatCents: number | null } | null = null;
  if (o.chargesVat && !notExpense) {
    if (!c.vat) return { error: "TVA_REQUISE" };
    if (c.vat.mode === "FACTURE" && source !== "RECUE") return { error: "TVA_INVALIDE" };
    if (c.vat.mode === "TAUX" && !vatRatesAt(o.rates, o.territory, s.on).includes(c.vat.rateBp)) return { error: "TAUX_INCONNU" };
    const ttc = c.amounts?.ttcCents ?? s.ttcCents;
    if (c.vat.mode === "MONTANT" && (ttc === null || c.vat.cents > Math.abs(ttc))) return { error: "TVA_INVALIDE" };
    vat = { vatMode: c.vat.mode, vatRateBp: c.vat.mode === "TAUX" ? c.vat.rateBp : null, vatCents: c.vat.mode === "MONTANT" ? c.vat.cents : null };
  }
  return {
    values: {
      category: c.category,
      notExpenseReason: c.notReason,
      vatMode: vat?.vatMode ?? null,
      vatRateBp: vat?.vatRateBp ?? null,
      vatCents: vat?.vatCents ?? null,
      amountTtcCents: notExpense ? null : (c.amounts?.ttcCents ?? null),
      amountHtCents: notExpense ? null : (c.amounts?.htCents ?? null),
      suggestedBy: c.suggestedBy,
    },
  };
}

const keyColumn = (source: ExpenseSource) =>
  source === "RECUE" ? expenseClassifications.receivedInvoiceId : source === "BANQUE" ? expenseClassifications.bankLineId : expenseClassifications.expenseEntryId;

async function writeClassification(tx: Tx, source: ExpenseSource, id: string, values: FicheValues, userId: string) {
  await tx
    .insert(expenseClassifications)
    .values({
      organizationId: ORG,
      source,
      receivedInvoiceId: source === "RECUE" ? id : null,
      bankLineId: source === "BANQUE" ? id : null,
      expenseEntryId: source === "SAISIE" ? id : null,
      ...values,
      updatedBy: userId,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({ target: [expenseClassifications.organizationId, keyColumn(source)], set: { ...values, updatedBy: userId, updatedAt: new Date() } });
}

export async function classifyExpense(tx: Tx, source: ExpenseSource, id: string, c: ClassifyInput, userId: string): Promise<{ ok: true } | { error: ClassifyError }> {
  const o = await expenseOptions(tx);
  const s = await sourceFacts(tx, source, id, o.territory);
  if (typeof s === "string") return { error: s };
  const checked = checkClassification(source, s, c, o);
  if ("error" in checked) return checked;
  await writeClassification(tx, source, id, checked.values, userId);
  return { ok: true };
}

// ---------------------------------------------------------------- Saisie

/** Saisie rapide : le frais et sa fiche dans la même transaction (ajustement de Nicolas, 15/12). */
export async function addEntry(tx: Tx, input: EntryInput, userId: string): Promise<{ id: string } | { error: ClassifyError }> {
  const o = await expenseOptions(tx);
  const checked = checkClassification("SAISIE", { on: input.spentOn, ttcCents: input.amountTtcCents, readable: true }, input.classification, o);
  if ("error" in checked) return checked;
  const [e] = await tx
    .insert(expenseEntries)
    .values({ organizationId: ORG, spentOn: input.spentOn, supplier: input.supplier, label: input.label, amountTtcCents: input.amountTtcCents, createdBy: userId })
    .returning({ id: expenseEntries.id });
  await writeClassification(tx, "SAISIE", e!.id, checked.values, userId);
  return { id: e!.id };
}

export async function deleteEntry(tx: Tx, id: string): Promise<{ ok: true } | { error: "INTROUVABLE" | "RELIEE" }> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"expense_doc:SAISIE:" + id}, 0))`);
  const [e] = await tx.select({ id: expenseEntries.id }).from(expenseEntries).where(and(eq(expenseEntries.id, id), isNull(expenseEntries.deletedAt)));
  if (!e) return { error: "INTROUVABLE" };
  const [l] = await tx.select({ id: expenseLinks.id }).from(expenseLinks).where(eq(expenseLinks.expenseEntryId, id));
  if (l) return { error: "RELIEE" };
  await tx.update(expenseEntries).set({ deletedAt: new Date() }).where(eq(expenseEntries.id, id));
  return { ok: true };
}

// ---------------------------------------------------------------- Liens

export type LinkError = "INTROUVABLE" | "DEJA_POINTEE" | "DEJA_RELIEE" | "MONTANTS_DIFFERENTS" | "AVOIR";

export async function linkExpense(tx: Tx, input: LinkInput, userId: string): Promise<{ ok: true } | { error: LinkError }> {
  const docKey = `${input.doc.source}:${input.doc.id}`;
  // Même verrou que le retrait d'import et les pointages de Ma banque ; puis le document.
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"bank_line:" + input.bankLineId}, 0))`);
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"expense_doc:" + docKey}, 0))`);
  const o = await expenseOptions(tx);
  const line = await sourceFacts(tx, "BANQUE", input.bankLineId, o.territory);
  if (typeof line === "string") return { error: line };
  let docTtc: number | null;
  if (input.doc.source === "RECUE") {
    const [r] = await tx.select().from(receivedInvoices).where(eq(receivedInvoices.id, input.doc.id));
    if (!r || r.state === "REFUSEE") return { error: "INTROUVABLE" };
    if (r.isCreditNote) return { error: "AVOIR" };
    const [c] = await tx.select({ ttc: expenseClassifications.amountTtcCents }).from(expenseClassifications).where(eq(expenseClassifications.receivedInvoiceId, r.id));
    docTtc = readable(r) ? r.totalTtcCents : (c?.ttc ?? null);
  } else {
    const [e] = await tx.select().from(expenseEntries).where(and(eq(expenseEntries.id, input.doc.id), isNull(expenseEntries.deletedAt)));
    if (!e) return { error: "INTROUVABLE" };
    docTtc = e.amountTtcCents;
  }
  if (docTtc === null || Math.abs(docTtc) !== line.ttcCents) return { error: "MONTANTS_DIFFERENTS" };

  // Ajustement de Nicolas (15/12) : un lien vers une facture refusée ne bloque plus la sortie.
  const existing = await tx
    .select({ id: expenseLinks.id, state: receivedInvoices.state })
    .from(expenseLinks)
    .leftJoin(receivedInvoices, eq(receivedInvoices.id, expenseLinks.receivedInvoiceId))
    .where(eq(expenseLinks.bankLineId, input.bankLineId));
  for (const x of existing) {
    if (x.state !== "REFUSEE") return { error: "DEJA_RELIEE" };
    await tx.delete(expenseLinks).where(eq(expenseLinks.id, x.id));
  }
  const docCol = input.doc.source === "RECUE" ? expenseLinks.receivedInvoiceId : expenseLinks.expenseEntryId;
  const [taken] = await tx.select({ id: expenseLinks.id }).from(expenseLinks).where(eq(docCol, input.doc.id));
  if (taken) return { error: "DEJA_RELIEE" };

  // Le document sans fiche reprend la catégorie de la sortie (sa TVA : celle de la facture).
  const docSource: ExpenseSource = input.doc.source;
  const [docFiche] = await tx.select({ id: expenseClassifications.id }).from(expenseClassifications).where(eq(keyColumn(docSource), input.doc.id));
  const [lineFiche] = await tx.select().from(expenseClassifications).where(eq(expenseClassifications.bankLineId, input.bankLineId));
  if (!docFiche && lineFiche && docSource === "RECUE") {
    const notExpense = lineFiche.category === "PAS_UN_FRAIS";
    await writeClassification(
      tx,
      "RECUE",
      input.doc.id,
      {
        category: lineFiche.category,
        notExpenseReason: lineFiche.notExpenseReason,
        vatMode: o.chargesVat && !notExpense ? (lineFiche.vatMode === "NON_RECUPERABLE" ? "NON_RECUPERABLE" : "FACTURE") : null,
        vatRateBp: null,
        vatCents: null,
        amountTtcCents: null,
        amountHtCents: null,
        suggestedBy: "AUCUN",
      },
      userId,
    );
  }
  await tx.insert(expenseLinks).values({
    organizationId: ORG,
    bankLineId: input.bankLineId,
    receivedInvoiceId: input.doc.source === "RECUE" ? input.doc.id : null,
    expenseEntryId: input.doc.source === "SAISIE" ? input.doc.id : null,
    createdBy: userId,
  });
  return { ok: true };
}

export async function unlinkExpense(tx: Tx, bankLineId: string): Promise<{ ok: true } | { error: "INTROUVABLE" }> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"bank_line:" + bankLineId}, 0))`);
  const gone = await tx.delete(expenseLinks).where(eq(expenseLinks.bankLineId, bankLineId)).returning({ id: expenseLinks.id });
  return gone.length ? { ok: true } : { error: "INTROUVABLE" };
}

