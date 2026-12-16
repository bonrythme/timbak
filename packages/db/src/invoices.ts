import { invoicePdfs } from "./file-stores/index.js";
import { createHash } from "node:crypto";
import { and, asc, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import {
  outgoingInfo,
  balanceAfterDeposits,
  creditNoteTotals,
  seriesOf,
  depositRemainingCents,
  sumByRate,
  type DepositDraftInput,
  type DeductionDto,
  type DepositInfo,
  type WorksTotals,
  creditableQty,
  documentTotals,
  dueDate,
  isWholeForUnit,
  type CreditNoteRequest,
  formatInvoiceNumber,
  invoiceMentions,
  legalFormLabel,
  localDate,
  operationNature,
  type DocumentTotals,
  type FrozenInvoice,
  type InvoiceClientSnapshot,
  type InvoiceCompanySnapshot,
  type InvoiceSeries,
  type Territory,
  invoiceBalance,
  invoiceState,
  operationDateValid,
  type ClientDto,
  type InvoiceDetailDto,
  type InvoiceDraftInput,
  type InvoiceKind,
  type InvoiceListItemDto,
  type ClientInvoiceFact,
  type InvoiceStatus,
  type IssueBlocker,
  type IssueReminder,
  type LineNature,
  type VatCategory,
} from "@timbak/shared";
import { outgoingForInvoices } from "./einvoice-outgoing.js";
import { reminderHistory, remindersStopped, withdrawStaleReminders } from "./reminders.js";
import { moveMatchToPayment } from "./bank-links.js";
import { getInvoiceSettings } from "./invoice-settings.js";
import {
  computeDeposit,
  deductionsByRate,
  frozenDeductions,
  liveBalanceDeducting,
  fullyCreditedIds,
  liveDeposits,
  quoteDepositBasis,
  type DepositComputation,
  type LiveDeposit,
  type QuoteDepositBasis,
} from "./invoice-deposits.js";
import type { Tx } from "./org-context.js";
import { recordStockMovement } from "./catalog.js";
import { getClient, getQuoteSettings, lockOrder, orgTerritory, vatContext, type VatContext } from "./quotes.js";
import {
  auditLogs,
  einvoiceInvoiceData,
  catalogItems,
  clients,
  invoiceCounters,
  invoiceDepositDeductions,
  invoiceDocuments,
  invoiceLines,
  invoicePayments,
  invoiceVatTotals,
  invoices,
  organizations,
  pendingActions,
  quoteLines,
  quotes,
  stockMovements,
} from "./schema/index.js";

/*
 * Factures et avoirs (T2.3, ADR-028), partie brouillons et lecture. Toujours appelé dans `withOrgContext` : la RLS
 * limite à l'entreprise et au dirigeant (ou à une tâche de fond). Les calculs viennent de `@timbak/shared` ; la base
 * fige une facture émise (déclencheur `invoices_freeze`).
 */

const ORG = sql`nullif(current_setting('app.org_id', true), '')::uuid`;
const USER = sql`nullif(current_setting('app.user_id', true), '')::uuid`;

// ---------------------------------------------------------------- Brouillons

export type InvoiceDraftError = "INTROUVABLE" | "PAS_UN_BROUILLON" | "CLIENT_INTROUVABLE" | "ARTICLE_INTROUVABLE" | "TOTAL_TROP_GRAND";

/** Un brouillon doit rester émettable quel que soit le taux : son total est vérifié au pire taux (100 %). */
function totalTooBig(input: InvoiceDraftInput): boolean {
  try {
    documentTotals(input.lines.map((l) => ({ qtyMilli: l.qtyMilli, unitPriceCents: l.unitPriceCents, vatBp: 10_000 })), { chargesVat: true });
    return false;
  } catch {
    return true;
  }
}

async function checkRefs(tx: Tx, input: InvoiceDraftInput): Promise<InvoiceDraftError | null> {
  if (totalTooBig(input)) return "TOTAL_TROP_GRAND";
  if (input.clientId && !(await tx.select({ id: clients.id }).from(clients).where(eq(clients.id, input.clientId)))[0]) return "CLIENT_INTROUVABLE";
  const itemIds = [...new Set(input.lines.flatMap((l) => (l.catalogItemId ? [l.catalogItemId] : [])))];
  if (itemIds.length > 0) {
    const found = await tx.select({ id: catalogItems.id }).from(catalogItems).where(inArray(catalogItems.id, itemIds));
    if (found.length !== itemIds.length) return "ARTICLE_INTROUVABLE";
  }
  return null;
}

async function insertLines(tx: Tx, invoiceId: string, lines: InvoiceDraftInput["lines"]): Promise<void> {
  if (lines.length === 0) return;
  await tx.insert(invoiceLines).values(
    lines.map((l, position) => ({
      organizationId: ORG,
      invoiceId,
      position,
      catalogItemId: l.catalogItemId,
      label: l.label,
      unit: l.unit,
      qtyMilli: l.qtyMilli,
      unitPriceCents: l.unitPriceCents,
      vatCategory: l.vatCategory,
      nature: l.nature,
    })),
  );
}

const draftColumns = (input: InvoiceDraftInput) => ({
  clientId: input.clientId,
  site: input.site,
  operationDate: input.operationDate,
  purchaseOrder: input.purchaseOrder,
  paymentDays: input.paymentDays,
  note: input.note,
});

/** Nouveau brouillon de facture sans devis (le lien vers un devis ne se fait que par `draftFromQuote`). */
export async function createInvoiceDraft(tx: Tx, input: InvoiceDraftInput, userId: string): Promise<{ id: string } | { error: InvoiceDraftError }> {
  const bad = await checkRefs(tx, input);
  if (bad) return { error: bad };
  const [r] = await tx
    .insert(invoices)
    .values({ organizationId: ORG, kind: "FACTURE", ...draftColumns(input), createdBy: userId })
    .returning({ id: invoices.id });
  if (!r) throw new Error("createInvoiceDraft : facture non créée");
  await insertLines(tx, r.id, input.lines);
  return { id: r.id };
}

/** Enregistre un brouillon en entier (dernier enregistrement gagnant, ADR-008). Le devis d'origine ne change pas. */
export async function saveInvoiceDraft(tx: Tx, id: string, input: InvoiceDraftInput): Promise<"OK" | InvoiceDraftError> {
  const [i] = await tx.select({ status: invoices.status, kind: invoices.kind }).from(invoices).where(eq(invoices.id, id)).for("update");
  // Une facture d'acompte ne se saisit pas ligne à ligne : `saveDepositDraft`.
  if (!i || i.kind === "ACOMPTE") return "INTROUVABLE";
  if (i.status !== "BROUILLON") return "PAS_UN_BROUILLON";
  const bad = await checkRefs(tx, input);
  if (bad) return bad;
  await tx
    .update(invoices)
    .set({ ...draftColumns(input), updatedAt: sql`now()` })
    .where(eq(invoices.id, id));
  await tx.delete(invoiceLines).where(eq(invoiceLines.invoiceId, id));
  await insertLines(tx, id, input.lines);
  return "OK";
}

/** Abandon d'un brouillon : il n'a pas de numéro, aucun trou n'est créé. */
export async function deleteInvoiceDraft(tx: Tx, id: string): Promise<"OK" | "INTROUVABLE" | "PAS_UN_BROUILLON"> {
  const [i] = await tx.select({ status: invoices.status }).from(invoices).where(eq(invoices.id, id)).for("update");
  if (!i) return "INTROUVABLE";
  if (i.status !== "BROUILLON") return "PAS_UN_BROUILLON";
  await tx.delete(invoices).where(eq(invoices.id, id));
  return "OK";
}

/**
 * Facture « vivante » d'un devis : un brouillon, ou une facture émise dont il reste une quantité non créditée.
 * Un devis n'a qu'une facture vivante à la fois (étape 1 : le devis est facturé en entier).
 */
export async function liveInvoiceForQuote(tx: Tx, quoteId: string, exceptId: string | null = null, issuedOnly = false): Promise<string | null> {
  const rows = await tx.execute<{ id: string }>(sql`
    SELECT i.id FROM invoices i
    WHERE i.quote_id = ${quoteId} AND i.kind = 'FACTURE' AND (${exceptId}::uuid IS NULL OR i.id <> ${exceptId}::uuid)
      AND ((i.status = 'BROUILLON' AND NOT ${issuedOnly}) OR EXISTS (
        SELECT 1 FROM invoice_lines l
        WHERE l.invoice_id = i.id
          AND l.qty_milli > coalesce((
            SELECT sum(c.qty_milli) FROM invoice_lines c JOIN invoices a ON a.id = c.invoice_id
            WHERE c.credited_line_id = l.id AND a.kind = 'AVOIR' AND a.status = 'EMISE'), 0)))
    ORDER BY i.created_at DESC
    LIMIT 1`);
  return rows[0]?.id ?? null;
}

const natureOf = (kind: "ARTICLE" | "PRESTATION" | null): LineNature => (kind === "ARTICLE" ? "BIEN" : "SERVICE");

/**
 * Brouillon de facture recopié d'un devis accepté (client, lieu, lignes). Le devis est verrouillé : deux demandes
 * simultanées donnent un seul brouillon, l'autre reçoit `DEVIS_DEJA_FACTURE`. Nature des lignes tirée du catalogue
 * (article = fourniture, prestation = service) ; une ligne libre est un service, modifiable dans le brouillon.
 */
export async function draftFromQuote(
  tx: Tx,
  quoteId: string,
  userId: string,
  today: string | null = null,
): Promise<{ id: string } | { error: "DEVIS_PAS_ACCEPTE" | "DEVIS_DEJA_FACTURE" | "INTROUVABLE" }> {
  const [q] = await tx.select({ status: quotes.status, clientId: quotes.clientId, site: quotes.site }).from(quotes).where(eq(quotes.id, quoteId)).for("update");
  if (!q) return { error: "INTROUVABLE" };
  if (q.status !== "ACCEPTE") return { error: "DEVIS_PAS_ACCEPTE" };
  if (await liveInvoiceForQuote(tx, quoteId)) return { error: "DEVIS_DEJA_FACTURE" };
  const lines = await tx
    .select({ l: quoteLines, kind: catalogItems.kind })
    .from(quoteLines)
    .leftJoin(catalogItems, eq(catalogItems.id, quoteLines.catalogItemId))
    .where(eq(quoteLines.quoteId, quoteId))
    .orderBy(asc(quoteLines.position));
  const settings = await getInvoiceSettings(tx);
  const [r] = await tx
    .insert(invoices)
    .values({ organizationId: ORG, kind: "FACTURE", clientId: q.clientId, quoteId, site: q.site, operationDate: today, paymentDays: settings.paymentDays, createdBy: userId })
    .returning({ id: invoices.id });
  if (!r) throw new Error("draftFromQuote : facture non créée");
  await insertLines(
    tx,
    r.id,
    lines.map(({ l, kind }) => ({
      catalogItemId: l.catalogItemId,
      label: l.label,
      unit: l.unit,
      qtyMilli: l.qtyMilli,
      unitPriceCents: l.unitPriceCents,
      vatCategory: l.vatCategory as VatCategory,
      nature: natureOf(kind),
    })),
  );
  return { id: r.id };
}

// ---------------------------------------------------------------- Factures d'acompte (T2.3 étape 2, ADR-029)

export type DepositDraftError = "INTROUVABLE" | "DEVIS_PAS_ACCEPTE" | "SOLDE_DEJA_EMIS" | "ACOMPTE_TROP_GRAND";

/**
 * Brouillon de facture d'acompte sur un devis accepté. Pas de ligne saisie : les lignes sont calculées à chaque lecture
 * et figées à l'émission. Mode par défaut : l'acompte prévu au devis s'il y en a un et qu'aucun acompte n'est encore
 * émis, sinon 30 %. Refusé si la facture de solde est déjà émise, ou si le devis est déjà entièrement demandé.
 */
export async function draftDepositFromQuote(tx: Tx, quoteId: string, userId: string, today: string | null = null): Promise<{ id: string } | { error: DepositDraftError }> {
  const [q] = await tx.select({ status: quotes.status, clientId: quotes.clientId, site: quotes.site }).from(quotes).where(eq(quotes.id, quoteId)).for("update");
  if (!q) return { error: "INTROUVABLE" };
  if (q.status !== "ACCEPTE") return { error: "DEVIS_PAS_ACCEPTE" };
  if (await liveInvoiceForQuote(tx, quoteId, null, true)) return { error: "SOLDE_DEJA_EMIS" };
  const basis = await quoteDepositBasis(tx, quoteId);
  if (!basis) return { error: "DEVIS_PAS_ACCEPTE" };
  const live = await liveDeposits(tx, quoteId);
  if (basis.totalTtcCents - live.reduce((s, d) => s + d.totalTtcCents, 0) <= 0) return { error: "ACOMPTE_TROP_GRAND" };
  const fromQuote = basis.depositCents !== null && basis.depositCents > 0 && live.length === 0;
  const settings = await getInvoiceSettings(tx);
  const [r] = await tx
    .insert(invoices)
    .values({
      organizationId: ORG,
      kind: "ACOMPTE",
      clientId: q.clientId,
      quoteId,
      site: q.site,
      operationDate: today,
      paymentDays: settings.paymentDays,
      depositMode: fromQuote ? "DEVIS" : "POURCENTAGE",
      depositValue: fromQuote ? null : 3000,
      createdBy: userId,
    })
    .returning({ id: invoices.id });
  if (!r) throw new Error("draftDepositFromQuote : facture non créée");
  return { id: r.id };
}

/** Enregistre un brouillon d'acompte (mode, valeur, date, délai, note), dernier enregistrement gagnant (ADR-008). */
export async function saveDepositDraft(tx: Tx, id: string, input: DepositDraftInput): Promise<"OK" | "INTROUVABLE" | "PAS_UN_BROUILLON"> {
  const [i] = await tx.select({ status: invoices.status, kind: invoices.kind }).from(invoices).where(eq(invoices.id, id)).for("update");
  if (!i || i.kind !== "ACOMPTE") return "INTROUVABLE";
  if (i.status !== "BROUILLON") return "PAS_UN_BROUILLON";
  await tx
    .update(invoices)
    .set({ depositMode: input.mode, depositValue: input.mode === "DEVIS" ? null : input.value, operationDate: input.operationDate, paymentDays: input.paymentDays, note: input.note, updatedAt: sql`now()` })
    .where(eq(invoices.id, id));
  return "OK";
}

/** Calcul d'un brouillon d'acompte au jour donné (taux en vigueur à la date des travaux, ou du jour). */
async function depositDraftView(tx: Tx, inv: Pick<InvoiceRow, "id" | "quoteId" | "depositMode" | "depositValue" | "operationDate">, today: string): Promise<{ basis: QuoteDepositBasis; comp: DepositComputation; vat: VatContext }> {
  const basis = await quoteDepositBasis(tx, inv.quoteId!);
  if (!basis) throw new Error("acompte : devis sans numéro");
  const vat = await vatContext(tx, inv.operationDate && inv.operationDate <= today ? inv.operationDate : today);
  const others = (await liveDeposits(tx, inv.quoteId!)).filter((d) => d.id !== inv.id);
  return { basis, comp: computeDeposit(basis, inv.depositMode!, inv.depositValue, others, vat), vat };
}

/** Totaux d'un acompte (TVA comprise dans le TTC) au format des totaux de document, avec une ligne par taux. */
function depositDocumentTotals(comp: DepositComputation): DocumentTotals {
  const t = comp.totals ?? { byRate: [], totalHtCents: 0, totalVatCents: 0, totalTtcCents: 0 };
  return { ...t, lines: comp.lines.map((l) => l.baseCents) };
}

const depositInfo = (inv: Pick<InvoiceRow, "depositMode" | "depositValue">, basis: QuoteDepositBasis, comp: Pick<DepositComputation, "alreadyRequestedCents" | "remainingCents">): DepositInfo => ({
  mode: inv.depositMode!,
  value: inv.depositValue,
  quoteDepositBp: basis.depositBp,
  quoteTotalTtcCents: basis.totalTtcCents,
  alreadyRequestedCents: comp.alreadyRequestedCents,
  remainingCents: comp.remainingCents,
});

const toDeductionDto = (d: LiveDeposit): DeductionDto => ({
  invoiceId: d.id,
  number: d.number,
  issuedOn: d.issuedOn,
  totalHtCents: d.totalHtCents,
  totalVatCents: d.totalVatCents,
  totalTtcCents: d.totalTtcCents,
  paid: d.paidCents >= d.totalTtcCents,
});

// ---------------------------------------------------------------- Lecture

type InvoiceRow = typeof invoices.$inferSelect;
type LineRow = typeof invoiceLines.$inferSelect & { stocked: boolean };

async function loadLines(tx: Tx, id: string): Promise<LineRow[]> {
  const rows = await tx
    .select({ l: invoiceLines, kind: catalogItems.kind })
    .from(invoiceLines)
    .leftJoin(catalogItems, eq(catalogItems.id, invoiceLines.catalogItemId))
    .where(eq(invoiceLines.invoiceId, id))
    .orderBy(asc(invoiceLines.position));
  return rows.map(({ l, kind }) => ({ ...l, stocked: kind === "ARTICLE" }));
}

/** Avoirs émis et paiements nets, par facture (une annulation de paiement retire le montant annulé). */
export async function invoiceFigures(tx: Tx, ids: string[]): Promise<Map<string, { creditedTtcCents: number; paidCents: number; lastPaidOn: string | null; lastCreditNote: string | null }>> {
  const out = new Map<string, { creditedTtcCents: number; paidCents: number; lastPaidOn: string | null; lastCreditNote: string | null }>();
  if (ids.length === 0) return out;
  for (const id of ids) out.set(id, { creditedTtcCents: 0, paidCents: 0, lastPaidOn: null, lastCreditNote: null });
  const credits = await tx
    .select({ id: invoices.creditedInvoiceId, ttc: sql<string>`sum(${invoices.totalTtcCents})::text`, last: sql<string | null>`max(${invoices.number})` })
    .from(invoices)
    .where(and(eq(invoices.kind, "AVOIR"), eq(invoices.status, "EMISE"), inArray(invoices.creditedInvoiceId, ids)))
    .groupBy(invoices.creditedInvoiceId);
  for (const c of credits) {
    const f = out.get(c.id!)!;
    f.creditedTtcCents = Number(c.ttc);
    f.lastCreditNote = c.last;
  }
  const pays = await tx
    .select({
      id: invoicePayments.invoiceId,
      net: sql<string>`sum(CASE WHEN ${invoicePayments.cancelsPaymentId} IS NULL THEN ${invoicePayments.amountCents} ELSE -${invoicePayments.amountCents} END)::text`,
      last: sql<string | null>`max(${invoicePayments.paidOn}) FILTER (WHERE ${invoicePayments.cancelsPaymentId} IS NULL AND NOT EXISTS (SELECT 1 FROM invoice_payments x WHERE x.cancels_payment_id = ${invoicePayments.id}))`,
    })
    .from(invoicePayments)
    .where(inArray(invoicePayments.invoiceId, ids))
    .groupBy(invoicePayments.invoiceId);
  for (const p of pays) {
    const f = out.get(p.id)!;
    f.paidCents = Number(p.net);
    f.lastPaidOn = p.last;
  }
  return out;
}

/** Totaux d'un brouillon : taux en vigueur à la date des travaux (ou du jour), jamais devinés (règle 5). */
function draftTotals(lines: LineRow[], vat: VatContext) {
  const vatKnown = vat.settings !== null && lines.every((l) => !vat.settings!.chargesVat || vat.rates.has(l.vatCategory as VatCategory));
  const chargesVat = vat.settings?.chargesVat ?? true;
  const rateOf = (l: LineRow) => (vatKnown && chargesVat ? (vat.rates.get(l.vatCategory as VatCategory) ?? 0) : 0);
  const totals = documentTotals(
    lines.map((l) => ({ qtyMilli: l.qtyMilli, unitPriceCents: l.unitPriceCents, vatBp: rateOf(l) })),
    { chargesVat: vatKnown && chargesVat },
  );
  return { vatKnown, chargesVat, totals, vatBpOf: (l: LineRow) => (vatKnown ? rateOf(l) : null) };
}

/**
 * Ce qui empêche d'émettre (conception §5), vérifié aussi par le serveur à l'émission. `today` : date locale du jour.
 */
export async function issueBlockers(tx: Tx, inv: Pick<InvoiceRow, "clientId" | "operationDate">, lines: { vatCategory: string }[], vat: VatContext, today: string): Promise<IssueBlocker[]> {
  const out: IssueBlocker[] = [];
  const client = inv.clientId ? await getClient(tx, inv.clientId) : null;
  if (client?.anonymizedAt) out.push("CLIENT_ANONYMISE");
  else if (!client || !client.kind || !client.addressLine1 || !client.postalCode || !client.city) out.push("CLIENT_INCOMPLET");
  if (!vat.settings || (vat.settings.chargesVat && lines.some((l) => !vat.rates.has(l.vatCategory as VatCategory)))) out.push("TAUX_NON_CONFIRMES");
  const settings = await getInvoiceSettings(tx);
  if (vat.settings?.chargesVat && !settings.vatNumberConfirmed) out.push("TVA_NUMERO_MANQUANT");
  const [org] = await tx
    .select({ legalName: organizations.legalName, a: organizations.addressLine1, p: organizations.postalCode, c: organizations.city, form: organizations.legalFormCode, siret: organizations.siret })
    .from(organizations);
  if (org?.form?.startsWith("5") && !settings.shareCapitalCents) out.push("CAPITAL_MANQUANT");
  if (lines.length === 0) out.push("AUCUNE_LIGNE");
  if (!inv.operationDate || !operationDateValid(inv.operationDate, today)) out.push("DATE_TRAVAUX_INVALIDE");
  // Le SIREN du vendeur est une mention obligatoire : une facture émise ne se corrige plus, il doit y être.
  if (!org?.legalName || !org.a || !org.p || !org.c || !org.siret) out.push("IDENTITE_MANQUANTE");
  return out;
}

/** Rappels non bloquants de l'aperçu (en ambre). */
async function reminders(tx: Tx, inv: InvoiceRow, lines: LineRow[], client: ClientDto | null, vatBpOf: (l: LineRow) => number | null): Promise<IssueReminder[]> {
  const out: IssueReminder[] = [];
  if (inv.quoteId) {
    const frozen = await tx.select({ cat: quoteLines.vatCategory, bp: quoteLines.vatBp }).from(quoteLines).where(eq(quoteLines.quoteId, inv.quoteId));
    const before = new Map(frozen.map((f) => [f.cat, f.bp]));
    if (lines.some((l) => before.has(l.vatCategory) && vatBpOf(l) !== null && before.get(l.vatCategory) !== vatBpOf(l))) out.push("TAUX_CHANGE_DEPUIS_DEVIS");
  }
  if (client?.kind === "PROFESSIONNEL" && !client.siren) out.push("SIREN_MANQUANT");
  if (lines.some((l) => l.unitPriceCents === 0)) out.push("LIGNE_A_ZERO");
  return out;
}

async function numberOf(tx: Tx, table: "invoice" | "quote", id: string | null): Promise<{ id: string; number: string | null } | null> {
  if (!id) return null;
  const [r] =
    table === "invoice"
      ? await tx.select({ number: invoices.number }).from(invoices).where(eq(invoices.id, id))
      : await tx.select({ number: quotes.number }).from(quotes).where(eq(quotes.id, id));
  return { id, number: r?.number ?? null };
}

/** Quantité déjà créditée par ligne de facture (avoirs émis). */
async function creditedByLine(tx: Tx, invoiceId: string): Promise<Map<string, number>> {
  const rows = await tx
    .select({ line: invoiceLines.creditedLineId, qty: sql<string>`sum(${invoiceLines.qtyMilli})::text` })
    .from(invoiceLines)
    .innerJoin(invoices, eq(invoices.id, invoiceLines.invoiceId))
    .where(and(eq(invoices.creditedInvoiceId, invoiceId), eq(invoices.status, "EMISE"), isNotNull(invoiceLines.creditedLineId)))
    .groupBy(invoiceLines.creditedLineId);
  return new Map(rows.map((r) => [r.line!, Number(r.qty)]));
}

/** Lignes d'un brouillon d'acompte, telles qu'elles seront figées à l'émission (une par taux, au forfait). */
function depositLineRows(inv: Pick<InvoiceRow, "id" | "organizationId">, comp: DepositComputation): LineRow[] {
  return comp.lines.map((l, position) => ({
    id: crypto.randomUUID(),
    organizationId: inv.organizationId,
    invoiceId: inv.id,
    position,
    catalogItemId: null,
    creditedLineId: null,
    label: l.label,
    unit: "FORFAIT",
    qtyMilli: 1000,
    unitPriceCents: l.baseCents,
    vatCategory: l.vatCategory,
    nature: l.nature,
    backToStock: false,
    vatBp: null,
    lineTotalCents: null,
    purchasePriceHtCents: null,
    costFrozen: false,
    stocked: false,
  }));
}

export async function getInvoice(tx: Tx, id: string, today: string): Promise<InvoiceDetailDto | null> {
  const [inv] = await tx.select().from(invoices).where(eq(invoices.id, id));
  if (!inv) return null;
  let lines = await loadLines(tx, id);
  const draft = inv.status === "BROUILLON";
  const live = inv.clientId ? await getClient(tx, inv.clientId) : null;
  // Facture émise : le client tel qu'il a été figé à l'émission (comme le PDF), jamais la fiche actuelle.
  const snap = draft ? null : (inv.clientSnapshot as Partial<ClientDto> | null);
  const client: ClientDto | null = snap && live ? { ...live, ...snap, id: live.id, archived: live.archived } : live;
  const f = (await invoiceFigures(tx, [id])).get(id)!;
  const payments = await tx.select().from(invoicePayments).where(eq(invoicePayments.invoiceId, id)).orderBy(asc(invoicePayments.createdAt));
  const cancelled = new Set(payments.flatMap((p) => (p.cancelsPaymentId ? [p.cancelsPaymentId] : [])));
  const creditNotes = await tx
    .select({ id: invoices.id, number: invoices.number, issuedOn: invoices.issuedOn, totalTtcCents: invoices.totalTtcCents })
    .from(invoices)
    .where(and(eq(invoices.creditedInvoiceId, id), eq(invoices.status, "EMISE")))
    .orderBy(asc(invoices.seq));
  const [doc] = await tx.select({ id: invoiceDocuments.id }).from(invoiceDocuments).where(eq(invoiceDocuments.invoiceId, id));

  let lineViews: { vatBp: number | null; lineTotalCents: number }[];
  let byRate: { vatBp: number; baseCents: number; vatCents: number }[];
  let ht: number, tva: number, ttc: number, chargesVat: boolean, vatKnown: boolean;
  let blockers: IssueBlocker[] = [];
  let reminderList: IssueReminder[] = [];
  let deposit: DepositInfo | null = null;
  let deductions: DeductionDto[] = [];
  let worksTotals: WorksTotals | null = null;
  if (draft && inv.kind === "ACOMPTE") {
    const v = await depositDraftView(tx, inv, today);
    lines = depositLineRows(inv, v.comp);
    const t = depositDocumentTotals(v.comp);
    lineViews = v.comp.lines.map((l, i) => ({ vatBp: v.comp.totals ? l.vatBp : null, lineTotalCents: t.lines[i]! }));
    byRate = t.byRate;
    ht = t.totalHtCents;
    tva = t.totalVatCents;
    ttc = t.totalTtcCents;
    chargesVat = v.vat.settings?.chargesVat ?? true;
    vatKnown = v.vat.settings !== null && (!chargesVat || v.basis.lines.every((l) => v.vat.rates.has(l.vatCategory)));
    blockers = await issueBlockers(tx, inv, v.basis.lines, v.vat, today);
    if (v.comp.blocker) blockers.push(v.comp.blocker);
    deposit = depositInfo(inv, v.basis, v.comp);
  } else if (draft) {
    const vat = await vatContext(tx, inv.operationDate && inv.operationDate <= today ? inv.operationDate : today);
    const t = draftTotals(lines, vat);
    lineViews = lines.map((l, i) => ({ vatBp: t.vatBpOf(l), lineTotalCents: t.totals.lines[i]! }));
    byRate = t.totals.byRate;
    ht = t.totals.totalHtCents;
    tva = t.totals.totalVatCents;
    ttc = t.totals.totalTtcCents;
    chargesVat = t.chargesVat;
    vatKnown = t.vatKnown;
    blockers = await issueBlockers(tx, inv, lines, vat, today);
    reminderList = await reminders(tx, inv, lines, client, t.vatBpOf);
    // Facture de solde : ce qui sera déduit (acomptes émis et non annulés), le reste à payer en totaux.
    const deps = inv.quoteId ? await liveDeposits(tx, inv.quoteId) : [];
    if (deps.length > 0) {
      deductions = deps.map(toDeductionDto);
      worksTotals = { byRate, totalHtCents: ht, totalVatCents: tva, totalTtcCents: ttc };
      if (vatKnown) {
        const net = balanceAfterDeposits(t.totals, deductionsByRate(deps), chargesVat);
        if ("error" in net) blockers.push("ACOMPTES_SUPERIEURS");
        else {
          byRate = net.byRate;
          ht = net.totalHtCents;
          tva = net.totalVatCents;
          ttc = net.totalTtcCents;
        }
      }
    }
  } else {
    lineViews = lines.map((l) => ({ vatBp: l.vatBp, lineTotalCents: l.lineTotalCents ?? 0 }));
    byRate = (await tx.select().from(invoiceVatTotals).where(eq(invoiceVatTotals.invoiceId, id)).orderBy(desc(invoiceVatTotals.vatBp))).map((r) => ({ vatBp: r.vatBp, baseCents: r.baseCents, vatCents: r.vatCents }));
    ht = inv.totalHtCents ?? 0;
    tva = inv.totalVatCents ?? 0;
    ttc = inv.totalTtcCents ?? 0;
    chargesVat = inv.chargesVat ?? true;
    vatKnown = true;
    if (inv.kind === "ACOMPTE") {
      const basis = await quoteDepositBasis(tx, inv.quoteId!);
      const others = (await liveDeposits(tx, inv.quoteId!)).filter((d) => d.id !== id);
      if (basis) {
        const already = others.reduce((s, d) => s + d.totalTtcCents, 0);
        deposit = depositInfo(inv, basis, { alreadyRequestedCents: already, remainingCents: depositRemainingCents(basis.totalTtcCents, others.map((d) => d.totalTtcCents)) });
      }
    } else if (inv.kind === "FACTURE") {
      const frozen = await frozenDeductions(tx, id);
      if (frozen.length > 0) {
        const paid = await invoiceFigures(tx, frozen.map((d) => d.depositInvoiceId));
        deductions = frozen.map((d) => {
          const dht = d.byRate.reduce((s, r) => s + r.baseCents, 0);
          const dvat = d.byRate.reduce((s, r) => s + r.vatCents, 0);
          return { invoiceId: d.depositInvoiceId, number: d.number, issuedOn: d.issuedOn, totalHtCents: dht, totalVatCents: dvat, totalTtcCents: dht + dvat, paid: (paid.get(d.depositInvoiceId)?.paidCents ?? 0) >= dht + dvat };
        });
        const dedHt = deductions.reduce((s, d) => s + d.totalHtCents, 0);
        const dedVat = deductions.reduce((s, d) => s + d.totalVatCents, 0);
        worksTotals = {
          byRate: chargesVat ? sumByRate([byRate, ...frozen.map((d) => d.byRate)]) : [],
          totalHtCents: ht + dedHt,
          totalVatCents: tva + dedVat,
          totalTtcCents: ttc + dedHt + dedVat,
        };
      }
    }
  }
  // Facture ou acompte émis : état, quantités créditables, reste à payer (un avoir n'en a pas).
  const issuedFacture = !draft && inv.kind !== "AVOIR";
  const credited = issuedFacture ? await creditedByLine(tx, id) : new Map<string, number>();
  const balance = { totalTtcCents: ttc, creditedTtcCents: f.creditedTtcCents, paidCents: f.paidCents };
  // Solde émis : « annulé » se juge sur les quantités créditées (montant net possiblement à 0 €, avoir plafonné).
  const isIssuedBalance = issuedFacture && inv.kind === "FACTURE" && deductions.length > 0;
  return {
    id: inv.id,
    kind: inv.kind,
    status: inv.status,
    number: inv.number,
    state: issuedFacture ? invoiceState({ ...balance, dueOn: inv.dueOn!, ...(isIssuedBalance ? { fullyCredited: (await fullyCreditedIds(tx, [id])).has(id) } : {}) }, today) : null,
    client,
    quote: await numberOf(tx, "quote", inv.quoteId),
    creditedInvoice: await numberOf(tx, "invoice", inv.creditedInvoiceId),
    correctsInvoice: await numberOf(tx, "invoice", inv.correctsInvoiceId),
    site: inv.site,
    operationDate: inv.operationDate,
    purchaseOrder: inv.purchaseOrder,
    paymentDays: inv.paymentDays,
    note: inv.note,
    deposit,
    deductions,
    worksTotals,
    lines: lines.map((l, i) => ({
      id: l.id,
      catalogItemId: l.catalogItemId,
      creditedLineId: l.creditedLineId,
      label: l.label,
      unit: l.unit,
      qtyMilli: l.qtyMilli,
      unitPriceCents: l.unitPriceCents,
      vatCategory: l.vatCategory as VatCategory,
      nature: l.nature,
      backToStock: l.backToStock,
      vatBp: lineViews[i]!.vatBp,
      lineTotalCents: lineViews[i]!.lineTotalCents,
      creditableQtyMilli: issuedFacture ? l.qtyMilli - (credited.get(l.id) ?? 0) : null,
      stocked: l.stocked,
    })),
    chargesVat,
    vatKnown,
    byRate,
    totalHtCents: ht,
    totalVatCents: tva,
    totalTtcCents: ttc,
    issuedOn: inv.issuedOn,
    dueOn: inv.dueOn,
    operationNature: inv.operationNature,
    issueBlockers: blockers,
    reminders: reminderList,
    creditedTtcCents: f.creditedTtcCents,
    paidCents: f.paidCents,
    balanceCents: issuedFacture ? invoiceBalance(balance) : 0,
    payments: payments
      .filter((p) => !p.cancelsPaymentId)
      .map((p) => ({ id: p.id, paidOn: p.paidOn, method: p.method, amountCents: p.amountCents, note: p.note, cancelled: cancelled.has(p.id), createdAt: p.createdAt.toISOString() })),
    creditNotes: creditNotes.map((c) => ({ id: c.id, number: c.number!, issuedOn: c.issuedOn!, totalTtcCents: c.totalTtcCents ?? 0 })),
    hasPdf: Boolean(doc),
    lastEmail: inv.status === "EMISE" ? await lastInvoiceEmail(tx, id) : null,
    paymentReminders: inv.status === "EMISE" && inv.kind !== "AVOIR" ? await reminderHistory(tx, id) : [],
    remindersStopped: inv.status === "EMISE" && inv.kind !== "AVOIR" ? await remindersStopped(tx, id) : false,
    einvoice: inv.status === "EMISE" ? outgoingInfo((await outgoingForInvoices(tx, [id])).get(id) ?? null) : null,
    updatedAt: inv.updatedAt.toISOString(),
  };
}

/** 200 factures et avoirs au plus, les plus récents d'abord. Le total d'un brouillon est calculé aux taux de sa date des travaux. */
/**
 * Factures émises d'un client, avec avoirs et paiements, pour les totaux de sa fiche (ADR-043) : mêmes chiffres que
 * « Mes factures » (`invoiceFigures`, factures de solde annulées par avoir comprises).
 */
export async function clientInvoiceFacts(tx: Tx, clientId: string): Promise<ClientInvoiceFact[]> {
  const rows = await tx
    .select({ id: invoices.id, kind: invoices.kind, issuedOn: invoices.issuedOn, dueOn: invoices.dueOn, ttc: invoices.totalTtcCents })
    .from(invoices)
    .where(and(eq(invoices.clientId, clientId), eq(invoices.status, "EMISE")));
  const ids = rows.filter((r) => r.kind !== "AVOIR").map((r) => r.id);
  const figs = await invoiceFigures(tx, ids);
  const balanceIds = new Set(
    ids.length ? (await tx.selectDistinct({ id: invoiceDepositDeductions.invoiceId }).from(invoiceDepositDeductions).where(inArray(invoiceDepositDeductions.invoiceId, ids))).map((r) => r.id) : [],
  );
  const cancelled = await fullyCreditedIds(tx, [...balanceIds]);
  return rows.map((r) => {
    const f = figs.get(r.id);
    return {
      kind: r.kind,
      issuedOn: r.issuedOn!,
      dueOn: r.dueOn ?? r.issuedOn!,
      totalTtcCents: r.ttc ?? 0,
      creditedTtcCents: f?.creditedTtcCents ?? 0,
      paidCents: f?.paidCents ?? 0,
      ...(balanceIds.has(r.id) ? { fullyCredited: cancelled.has(r.id) } : {}),
    };
  });
}

export async function listInvoices(tx: Tx, today: string, o: { clientId?: string } = {}): Promise<InvoiceListItemDto[]> {
  const rows = await tx
    .select({ i: invoices, clientName: clients.name })
    .from(invoices)
    .leftJoin(clients, eq(clients.id, invoices.clientId))
    .where(o.clientId ? eq(invoices.clientId, o.clientId) : undefined)
    .orderBy(desc(invoices.updatedAt), desc(invoices.id))
    .limit(200);
  const drafts = rows.filter((r) => r.i.status === "BROUILLON");
  const draftLines = drafts.length
    ? (await tx.select().from(invoiceLines).where(inArray(invoiceLines.invoiceId, drafts.map((d) => d.i.id)))).map((l) => ({ ...l, stocked: false }))
    : [];
  const vatByDate = new Map<string, VatContext>();
  const vatAt = async (d: string) => {
    if (!vatByDate.has(d)) vatByDate.set(d, await vatContext(tx, d));
    return vatByDate.get(d)!;
  };
  const issued = rows.filter((r) => r.i.status === "EMISE" && r.i.kind !== "AVOIR").map((r) => r.i.id);
  const figs = await invoiceFigures(tx, issued);
  // Factures de solde émises : elles ont des déductions figées.
  const balanceIds = new Set(
    issued.length
      ? (await tx.selectDistinct({ id: invoiceDepositDeductions.invoiceId }).from(invoiceDepositDeductions).where(inArray(invoiceDepositDeductions.invoiceId, issued))).map((r) => r.id)
      : [],
  );
  const balancesCancelled = await fullyCreditedIds(tx, [...balanceIds]);
  const depositsByQuote = new Map<string, LiveDeposit[]>();
  const depositsOf = async (quoteId: string) => {
    if (!depositsByQuote.has(quoteId)) depositsByQuote.set(quoteId, await liveDeposits(tx, quoteId));
    return depositsByQuote.get(quoteId)!;
  };
  const creditedNumbers = new Map<string, string | null>();
  const creditedIds = [...new Set(rows.flatMap((r) => (r.i.creditedInvoiceId ? [r.i.creditedInvoiceId] : [])))];
  if (creditedIds.length) for (const c of await tx.select({ id: invoices.id, number: invoices.number }).from(invoices).where(inArray(invoices.id, creditedIds))) creditedNumbers.set(c.id, c.number);

  const sent = await outgoingForInvoices(tx, rows.filter((r) => r.i.status === "EMISE").map((r) => r.i.id));

  const out: InvoiceListItemDto[] = [];
  for (const { i, clientName } of rows) {
    let total = i.totalTtcCents ?? 0;
    let isBalance = balanceIds.has(i.id);
    if (i.status === "BROUILLON" && i.kind === "ACOMPTE") {
      total = (await depositDraftView(tx, i, today)).comp.totals?.totalTtcCents ?? 0;
    } else if (i.status === "BROUILLON") {
      const d = i.operationDate && i.operationDate <= today ? i.operationDate : today;
      const t = draftTotals(draftLines.filter((l) => l.invoiceId === i.id), await vatAt(d));
      total = t.totals.totalTtcCents;
      const deps = i.kind === "FACTURE" && i.quoteId ? await depositsOf(i.quoteId) : [];
      if (deps.length > 0) {
        isBalance = true;
        const net = t.vatKnown ? balanceAfterDeposits(t.totals, deductionsByRate(deps), t.chargesVat) : null;
        if (net && !("error" in net)) total = net.totalTtcCents;
      }
    }
    const f = figs.get(i.id);
    const state = f
      ? invoiceState(
          { totalTtcCents: total, creditedTtcCents: f.creditedTtcCents, paidCents: f.paidCents, dueOn: i.dueOn!, ...(balanceIds.has(i.id) ? { fullyCredited: balancesCancelled.has(i.id) } : {}) },
          today,
        )
      : null;
    out.push({
      id: i.id,
      kind: i.kind as InvoiceKind,
      status: i.status as InvoiceStatus,
      number: i.number,
      state,
      clientName: (i.clientSnapshot as { name?: string } | null)?.name ?? clientName ?? null,
      totalTtcCents: total,
      issuedOn: i.issuedOn,
      dueOn: i.dueOn,
      paidOn: state === "PAYEE" ? (f?.lastPaidOn ?? null) : null,
      creditedInvoiceNumber: i.creditedInvoiceId ? (creditedNumbers.get(i.creditedInvoiceId) ?? null) : null,
      isBalance,
      cancelledBy: state === "ANNULEE_PAR_AVOIR" ? (f?.lastCreditNote ?? null) : null,
      einvoice: outgoingInfo(sent.get(i.id) ?? null),
      updatedAt: i.updatedAt.toISOString(),
    });
  }
  return out;
}

/** Facture verrouillée pour une suite (émission, avoir, paiement) : statut et type lus sous verrou. */
export async function lockInvoice(tx: Tx, id: string): Promise<InvoiceRow | undefined> {
  const [i] = await tx.select().from(invoices).where(eq(invoices.id, id)).for("update");
  return i;
}


// ---------------------------------------------------------------- Émission (niveau 3 : clic du dirigeant uniquement)

export type IssueError = "INTROUVABLE" | "PAS_UN_BROUILLON" | "FACTURE_CHANGEE" | "TOTAL_TROP_GRAND" | "DEVIS_PAS_ACCEPTE" | "DEVIS_DEJA_FACTURE" | "SOLDE_DEJA_EMIS" | IssueBlocker;

export interface IssueDeps {
  now: Date;
  /** Le dirigeant connecté (la base vérifie qu'il est bien `app.user_id`). */
  userId: string;
  /** Ce que le dirigeant a vu à l'aperçu : refus `FACTURE_CHANGEE` si le brouillon ou son total ont changé depuis. */
  seen: { updatedAt: string; totalTtcCents: number };
  /** Fabrique le PDF à partir des données figées (module unique `apps/api/src/pdf`). */
  buildPdf: (frozen: FrozenInvoice) => Promise<Uint8Array>;
}

/** Mouvement de stock impossible pendant une émission (quantité hors bornes) : toute la transaction est annulée. */
export class InvoiceStockError extends Error {
  constructor(readonly code: string) {
    super(`facture : mouvement de stock refusé (${code})`);
  }
}

async function move(tx: Tx, m: Parameters<typeof recordStockMovement>[1]): Promise<void> {
  const r = await recordStockMovement(tx, m);
  if ("error" in r) throw new InvoiceStockError(r.error);
}

/**
 * Sortie de stock d'une facture (conception §8, étape 7). Articles triés par identifiant croissant (même ordre que les
 * devis : aucun interblocage). Avec devis : d'abord la réservation restante du devis (source DEVIS), le reste en sortie
 * directe (source FACTURE), puis libération de ce qui resterait réservé pour ce devis (source DEVIS) : la réservation
 * du devis tombe à 0. Stock négatif permis (ADR-025).
 */
async function issueStockFor(tx: Tx, invoiceId: string, quoteId: string | null, lines: LineRow[]): Promise<void> {
  const invoiced = new Map<string, number>();
  for (const l of lines) if (l.stocked && l.catalogItemId) invoiced.set(l.catalogItemId.toLowerCase(), (invoiced.get(l.catalogItemId.toLowerCase()) ?? 0) + l.qtyMilli);
  const reserved = new Map<string, number>();
  if (quoteId) {
    const net = await tx
      .select({ itemId: stockMovements.itemId, r: sql<string>`sum(${stockMovements.reservedDeltaMilli})::text` })
      .from(stockMovements)
      .where(and(eq(stockMovements.sourceKind, "DEVIS"), eq(stockMovements.sourceId, quoteId)))
      .groupBy(stockMovements.itemId);
    for (const n of net) if (Number(n.r) > 0) reserved.set(n.itemId.toLowerCase(), Number(n.r));
  }
  for (const itemId of lockOrder([...invoiced.keys(), ...reserved.keys()])) {
    const qty = invoiced.get(itemId) ?? 0;
    const resv = reserved.get(itemId) ?? 0;
    const fromRes = Math.min(qty, resv);
    if (fromRes > 0) await move(tx, { itemId, kind: "SORTIE_RESERVEE", qtyMilli: fromRes, source: { kind: "DEVIS", id: quoteId! } });
    if (qty > fromRes) await move(tx, { itemId, kind: "SORTIE_DIRECTE", qtyMilli: qty - fromRes, source: { kind: "FACTURE", id: invoiceId } });
    if (resv > fromRes) await move(tx, { itemId, kind: "LIBERATION", qtyMilli: resv - fromRes, source: { kind: "DEVIS", id: quoteId! } });
  }
}

interface EmitInput {
  inv: InvoiceRow;
  lines: LineRow[];
  /** Taux figé de chaque ligne, dans l'ordre des lignes. */
  vatBps: number[];
  totals: DocumentTotals;
  chargesVat: boolean;
  today: string;
  territory: Territory;
  credited: { number: string; issuedOn: string } | null;
  deps: Pick<IssueDeps, "now" | "buildPdf">;
  /** Mouvements de stock, faits après l'attribution du numéro et avant le PDF. */
  stock: () => Promise<void>;
  /** Avoir : le client tel qu'il a été figé sur la facture créditée. */
  clientSnap?: InvoiceClientSnapshot;
  /** Facture de solde (déductions, travaux) ou avoir d'un solde (part réglée par les acomptes) : pour le PDF. */
  extra?: Pick<FrozenInvoice, "deductions" | "works" | "coveredByDeposits"> | undefined;
  /** Facture de solde : déductions à figer (après le compteur, la facture est encore un brouillon). */
  deductions?: LiveDeposit[];
}

/**
 * Cœur commun à la facture et à l'avoir : compteur verrouillé (rang + 1), copies figées, totaux par taux, stock, PDF,
 * empreinte au journal, puis statut Émise. Toute erreur annule tout, numéro compris : aucun trou.
 */
/**
 * T2.6 (ADR-036) : prix d'achat figé sur les lignes, dans la transaction d'émission (la facture est encore un brouillon).
 * Ligne d'avoir : l'état de sa ligne d'origine (prix et gel), pour que facture et avoir s'annulent toujours. Autre ligne :
 * figée, avec le prix d'achat actuel de l'article quand il existe et que l'unité est la même ; sinon sans prix. Le prix
 * ne va jamais dans la copie figée (PDF, plateforme).
 */
async function freezeCosts(tx: Tx, inv: InvoiceRow): Promise<void> {
  if (inv.kind === "AVOIR") {
    await tx.execute(sql`UPDATE invoice_lines l SET purchase_price_ht_cents = o.purchase_price_ht_cents, cost_frozen = o.cost_frozen
      FROM invoice_lines o WHERE l.invoice_id = ${inv.id} AND o.id = l.credited_line_id`);
    return;
  }
  await tx.execute(sql`UPDATE invoice_lines l SET cost_frozen = true,
      purchase_price_ht_cents = (SELECT c.purchase_price_cents FROM catalog_items c WHERE c.id = l.catalog_item_id AND c.unit = l.unit)
    WHERE l.invoice_id = ${inv.id}`);
}

async function emit(tx: Tx, e: EmitInput): Promise<{ number: string; sha256: string }> {
  const { inv, lines, totals } = e;
  const series: InvoiceSeries = seriesOf(inv.kind);
  const year = Number(e.today.slice(0, 4));
  const [counter] = await tx
    .insert(invoiceCounters)
    .values({ organizationId: ORG, series, year, lastSeq: 1 })
    .onConflictDoUpdate({ target: [invoiceCounters.organizationId, invoiceCounters.series, invoiceCounters.year], set: { lastSeq: sql`${invoiceCounters.lastSeq} + 1` } })
    .returning({ seq: invoiceCounters.lastSeq });
  const seq = counter!.seq;
  const number = formatInvoiceNumber(series, year, seq);

  const [org] = await tx.select().from(organizations);
  const live = e.clientSnap ? null : inv.clientId ? await getClient(tx, inv.clientId) : null;
  const client = e.clientSnap ?? (live?.kind ? { ...live, kind: live.kind } : null);
  if (!org || !client) throw new Error("emit : données lues incohérentes");
  const settings = await getInvoiceSettings(tx);
  const quoteSettings = await getQuoteSettings(tx);
  const [quote] = inv.quoteId ? await tx.select({ number: quotes.number }).from(quotes).where(eq(quotes.id, inv.quoteId)) : [];
  const natures = lines.map((l) => l.nature);
  const nature = operationNature(natures);
  const company: InvoiceCompanySnapshot = {
    legalName: org.legalName!,
    isIndividual: org.legalFormCode === "1000",
    legalFormLabel: org.legalFormCode ? legalFormLabel(org.legalFormCode) : null,
    addressLine1: org.addressLine1!,
    addressLine2: org.addressLine2,
    postalCode: org.postalCode!,
    city: org.city!,
    siret: org.siret,
    vatNumber: settings.vatNumberConfirmed ? settings.vatNumber : null,
  };
  const clientSnap: InvoiceClientSnapshot = {
    name: client.name,
    email: client.email,
    phone: client.phone,
    addressLine1: client.addressLine1,
    addressLine2: client.addressLine2,
    postalCode: client.postalCode,
    city: client.city,
    kind: client.kind,
    siren: client.siren,
    ...(client.country ? { country: client.country } : {}),
  };
  const mentions = invoiceMentions({
    issuedOn: e.today,
    territory: e.territory,
    chargesVat: e.chargesVat,
    company: { isIndividual: company.isIndividual, isCommercialCompany: Boolean(org.legalFormCode?.startsWith("5")), shareCapitalCents: settings.shareCapitalCents, registration: settings.registration },
    clientKind: client.kind,
    hasGoods: natures.includes("BIEN"),
    settings,
    insurance: { insurerName: quoteSettings.insurerName, insurancePolicy: quoteSettings.insurancePolicy, insuranceArea: quoteSettings.insuranceArea },
  });
  const due = inv.kind === "AVOIR" ? e.today : dueDate(e.today, inv.paymentDays);
  const frozen: FrozenInvoice = {
    kind: inv.kind,
    number,
    issuedOn: e.today,
    dueOn: due,
    operationDate: inv.operationDate!,
    operationNature: nature,
    paymentDays: inv.paymentDays,
    purchaseOrder: inv.purchaseOrder,
    site: inv.site,
    note: inv.note,
    quoteNumber: quote?.number ?? null,
    credited: e.credited,
    company,
    client: clientSnap,
    lines: lines.map((l, i) => ({ label: l.label, unit: l.unit, qtyMilli: l.qtyMilli, unitPriceCents: l.unitPriceCents, vatBp: e.vatBps[i]!, lineTotalCents: totals.lines[i]!, nature: l.nature })),
    chargesVat: e.chargesVat,
    byRate: totals.byRate,
    totalHtCents: totals.totalHtCents,
    totalVatCents: totals.totalVatCents,
    totalTtcCents: totals.totalTtcCents,
    mentions,
    territory: e.territory,
    ...e.extra,
  };

  // Lignes et totaux d'abord (la facture est encore un brouillon), puis stock, PDF, journal, et enfin le statut.
  for (const [i, l] of lines.entries()) {
    await tx.update(invoiceLines).set({ vatBp: e.vatBps[i]!, lineTotalCents: totals.lines[i]! }).where(eq(invoiceLines.id, l.id));
  }
  await freezeCosts(tx, inv);
  for (const d of e.deductions ?? []) {
    await tx.insert(invoiceDepositDeductions).values(
      d.byRate.map((r) => ({ organizationId: ORG, invoiceId: inv.id, depositInvoiceId: d.id, depositNumber: d.number, depositIssuedOn: d.issuedOn, vatBp: r.vatBp, baseCents: r.baseCents, vatCents: r.vatCents })),
    );
  }
  if (totals.byRate.length > 0) {
    await tx.insert(invoiceVatTotals).values(totals.byRate.map((r) => ({ organizationId: ORG, invoiceId: inv.id, vatBp: r.vatBp, baseCents: r.baseCents, vatCents: r.vatCents })));
  }
  await e.stock();
  const pdf = Buffer.from(await e.deps.buildPdf(frozen));
  const sha256 = createHash("sha256").update(pdf).digest("hex");
  await invoicePdfs.put(tx, inv.id, pdf, sha256);
  // T2.4 étape 3b (ADR-033) : la copie figée qui a servi au PDF, pour fabriquer les données officielles au dépôt.
  await tx.insert(einvoiceInvoiceData).values({ organizationId: ORG, invoiceId: inv.id, frozen });
  await tx.insert(auditLogs).values({ organizationId: ORG, userId: USER, action: inv.kind === "AVOIR" ? "CREDIT_NOTE_ISSUED" : "INVOICE_ISSUED", entityType: "INVOICE", entityId: inv.id, sha256 });
  await tx
    .update(invoices)
    .set({
      status: "EMISE",
      series,
      year,
      seq,
      number,
      issuedOn: e.today,
      dueOn: due,
      operationNature: nature,
      chargesVat: e.chargesVat,
      totalHtCents: totals.totalHtCents,
      totalVatCents: totals.totalVatCents,
      totalTtcCents: totals.totalTtcCents,
      companySnapshot: company,
      clientSnapshot: clientSnap,
      mentionsSnapshot: mentions,
      issuedBy: USER,
      issuedAt: e.deps.now,
      updatedAt: sql`now()`,
    })
    .where(eq(invoices.id, inv.id));
  return { number, sha256 };
}

/**
 * Émet une facture, en une seule transaction (conception §8) : verrou facture → devis → compteur → stock trié → PDF →
 * journal. Réservé au dirigeant connecté ; la base refuse toute autre émission (déclencheur `invoices_freeze`).
 */
export async function issueInvoice(tx: Tx, id: string, deps: IssueDeps): Promise<{ number: string; sha256: string } | { error: IssueError }> {
  const inv = await lockInvoice(tx, id);
  if (!inv || inv.kind === "AVOIR") return { error: "INTROUVABLE" };
  if (inv.status !== "BROUILLON") return { error: "PAS_UN_BROUILLON" };
  if (inv.updatedAt.toISOString() !== deps.seen.updatedAt) return { error: "FACTURE_CHANGEE" };
  if (inv.quoteId) {
    // Verrou du devis : les acomptes et le solde d'un même devis s'émettent l'un après l'autre (reste du devis exact).
    const [q] = await tx.select({ status: quotes.status }).from(quotes).where(eq(quotes.id, inv.quoteId)).for("update");
    if (!q || q.status !== "ACCEPTE") return { error: "DEVIS_PAS_ACCEPTE" };
    if (inv.kind === "FACTURE" && (await liveInvoiceForQuote(tx, inv.quoteId, id))) return { error: "DEVIS_DEJA_FACTURE" };
    if (inv.kind === "ACOMPTE" && (await liveInvoiceForQuote(tx, inv.quoteId, null, true))) return { error: "SOLDE_DEJA_EMIS" };
    // Solde : les acomptes émis sont verrouillés (ordre des identifiants) avant d'être lus, pour qu'un avoir d'acompte
    // en cours se termine d'abord et qu'aucun acompte annulé ne soit déduit. Un avoir ne prend jamais le verrou du
    // devis : pas d'interblocage.
    if (inv.kind === "FACTURE") {
      await tx.execute(sql`SELECT id FROM invoices WHERE quote_id = ${inv.quoteId} AND kind::text = 'ACOMPTE' AND status = 'EMISE' ORDER BY id FOR UPDATE`);
    }
  }
  const territory = await orgTerritory(tx);
  const today = localDate(deps.now, territory);
  if (inv.kind === "ACOMPTE") return issueDeposit(tx, inv, today, territory, deps);

  const lines = await loadLines(tx, id);
  const rateDate = inv.operationDate && inv.operationDate <= today ? inv.operationDate : today;
  const vat = await vatContext(tx, rateDate);
  const blockers = await issueBlockers(tx, inv, lines, vat, today);
  if (blockers.length > 0) return { error: blockers[0]! };

  const chargesVat = vat.settings!.chargesVat;
  const vatBps = lines.map((l) => (chargesVat ? vat.rates.get(l.vatCategory as VatCategory)! : 0));
  let works: DocumentTotals;
  try {
    works = documentTotals(
      lines.map((l, i) => ({ qtyMilli: l.qtyMilli, unitPriceCents: l.unitPriceCents, vatBp: vatBps[i]! })),
      { chargesVat },
    );
  } catch {
    return { error: "TOTAL_TROP_GRAND" };
  }
  // Facture de solde : acomptes émis et non annulés, lus sous le verrou du devis, déduits taux par taux.
  const deposits = inv.quoteId ? await liveDeposits(tx, inv.quoteId) : [];
  let totals = works;
  let extra: EmitInput["extra"];
  if (deposits.length > 0) {
    const net = balanceAfterDeposits(works, deductionsByRate(deposits), chargesVat);
    if ("error" in net) return { error: "ACOMPTES_SUPERIEURS" };
    totals = net;
    extra = {
      deductions: deposits.map((d) => ({ number: d.number, issuedOn: d.issuedOn, totalHtCents: d.totalHtCents, totalVatCents: d.totalVatCents, totalTtcCents: d.totalTtcCents })),
      works: { byRate: works.byRate, totalHtCents: works.totalHtCents, totalVatCents: works.totalVatCents, totalTtcCents: works.totalTtcCents },
    };
  }
  if (totals.totalTtcCents !== deps.seen.totalTtcCents) return { error: "FACTURE_CHANGEE" };
  const r = await emit(tx, { inv, lines, vatBps, totals, chargesVat, today, territory, credited: null, deps, extra, deductions: deposits, stock: () => issueStockFor(tx, id, inv.quoteId, lines) });
  if (inv.correctsInvoiceId) await carryPayments(tx, inv.correctsInvoiceId, id, r.number);
  return r;
}

/**
 * Émission d'une facture d'acompte (sous le verrou du devis) : montant et répartition recalculés, lignes calculées
 * figées (une par taux, au forfait), aucun mouvement de stock (la réservation du devis reste jusqu'au solde).
 */
async function issueDeposit(tx: Tx, inv: InvoiceRow, today: string, territory: Territory, deps: IssueDeps): Promise<{ number: string; sha256: string } | { error: IssueError }> {
  const v = await depositDraftView(tx, inv, today);
  const blockers = await issueBlockers(tx, inv, v.basis.lines, v.vat, today);
  if (v.comp.blocker) blockers.push(v.comp.blocker);
  if (blockers.length > 0) return { error: blockers[0]! };
  if (!v.comp.totals || v.comp.lines.length === 0) return { error: "TAUX_NON_CONFIRMES" };
  const totals = depositDocumentTotals(v.comp);
  if (totals.totalTtcCents !== deps.seen.totalTtcCents) return { error: "FACTURE_CHANGEE" };
  await tx.delete(invoiceLines).where(eq(invoiceLines.invoiceId, inv.id));
  await insertLines(
    tx,
    inv.id,
    v.comp.lines.map((l) => ({ catalogItemId: null, label: l.label, unit: "FORFAIT", qtyMilli: 1000, unitPriceCents: l.baseCents, vatCategory: l.vatCategory, nature: l.nature })),
  );
  const lines = await loadLines(tx, inv.id);
  const chargesVat = v.vat.settings!.chargesVat;
  const r = await emit(tx, { inv, lines, vatBps: v.comp.lines.map((l) => l.vatBp), totals, chargesVat, today, territory, credited: null, deps, stock: async () => {} });
  if (inv.correctsInvoiceId) await carryPayments(tx, inv.correctsInvoiceId, inv.id, r.number);
  return r;
}

// ---------------------------------------------------------------- Avoirs et correction (niveau 3)

export type CreditError = "INTROUVABLE" | "PAS_UNE_FACTURE_EMISE" | "QUANTITE_TROP_GRANDE" | "RIEN_A_CREDITER" | "AVOIR_TOTAL_SEULEMENT" | "ACOMPTE_DEJA_DEDUIT";
type CreditDeps = Pick<IssueDeps, "now" | "userId" | "buildPdf">;

/** Totaux déjà crédités sur une facture (avoirs émis), par taux. */
async function creditedTotals(tx: Tx, invoiceId: string): Promise<{ totalHtCents: number; byRate: { vatBp: number; baseCents: number; vatCents: number }[] }> {
  const [ht] = await tx
    .select({ ht: sql<string>`coalesce(sum(${invoices.totalHtCents}), 0)::text` })
    .from(invoices)
    .where(and(eq(invoices.creditedInvoiceId, invoiceId), eq(invoices.status, "EMISE")));
  const rates = await tx
    .select({ vatBp: invoiceVatTotals.vatBp, base: sql<string>`sum(${invoiceVatTotals.baseCents})::text`, vat: sql<string>`sum(${invoiceVatTotals.vatCents})::text` })
    .from(invoiceVatTotals)
    .innerJoin(invoices, eq(invoices.id, invoiceVatTotals.invoiceId))
    .where(and(eq(invoices.creditedInvoiceId, invoiceId), eq(invoices.status, "EMISE")))
    .groupBy(invoiceVatTotals.vatBp);
  return { totalHtCents: Number(ht?.ht ?? 0), byRate: rates.map((r) => ({ vatBp: r.vatBp, baseCents: Number(r.base), vatCents: Number(r.vat) })) };
}

/**
 * Émet un avoir sur une facture émise (conception §8) : facture d'origine verrouillée, quantités restantes contrôlées,
 * série A, totaux plafonnés au reste (`creditNoteTotals`), PDF, journal, puis « Retour client » pour les articles cochés.
 * Jamais proposé ni préparé par l'assistant (niveau 3, CLAUDE.md §6).
 */
export async function issueCreditNote(tx: Tx, invoiceId: string, req: Omit<CreditNoteRequest, "reason"> & { reason?: string | null }, deps: CreditDeps): Promise<{ id: string; number: string; sha256: string } | { error: CreditError }> {
  const orig = await lockInvoice(tx, invoiceId);
  if (!orig) return { error: "INTROUVABLE" };
  if (orig.kind === "AVOIR" || orig.status !== "EMISE") return { error: "PAS_UNE_FACTURE_EMISE" };
  if (orig.kind === "ACOMPTE") {
    // Un acompte s'annule en entier, et seulement s'il n'est pas déduit par une facture de solde encore vivante
    // (sinon le client paierait deux fois) ; une fois le solde annulé par avoir, il redevient libre.
    if (req.mode !== "TOUT") return { error: "AVOIR_TOTAL_SEULEMENT" };
    if (await liveBalanceDeducting(tx, invoiceId)) return { error: "ACOMPTE_DEJA_DEDUIT" };
  }
  const lines = await loadLines(tx, invoiceId);
  const done = await creditedByLine(tx, invoiceId);
  const rest = new Map(lines.map((l) => [l.id, creditableQty(l.qtyMilli, done.get(l.id) ?? 0)]));

  let wanted: { line: LineRow; qtyMilli: number; backToStock: boolean }[];
  if (req.mode === "TOUT") {
    wanted = lines.filter((l) => rest.get(l.id)! > 0).map((l) => ({ line: l, qtyMilli: rest.get(l.id)!, backToStock: Boolean(req.backToStock) && l.stocked }));
  } else {
    wanted = [];
    for (const w of req.lines ?? []) {
      const line = lines.find((l) => l.id === w.lineId);
      if (!line) return { error: "INTROUVABLE" };
      if (w.qtyMilli > rest.get(line.id)!) return { error: "QUANTITE_TROP_GRANDE" };
      if (!isWholeForUnit(w.qtyMilli, line.unit)) return { error: "QUANTITE_TROP_GRANDE" };
      wanted.push({ line, qtyMilli: w.qtyMilli, backToStock: w.backToStock && line.stocked });
    }
    wanted.sort((a, b) => a.line.position - b.line.position);
  }
  if (wanted.length === 0) return { error: "RIEN_A_CREDITER" };
  const creditsEverything = lines.every((l) => rest.get(l.id)! === (wanted.find((w) => w.line.id === l.id)?.qtyMilli ?? 0));

  const chargesVat = orig.chargesVat ?? true;
  const invoiceRates = (await tx.select().from(invoiceVatTotals).where(eq(invoiceVatTotals.invoiceId, invoiceId))).map((r) => ({ vatBp: r.vatBp, baseCents: r.baseCents, vatCents: r.vatCents }));
  const totals = creditNoteTotals({
    lines: wanted.map((w) => ({ qtyMilli: w.qtyMilli, unitPriceCents: w.line.unitPriceCents, vatBp: w.line.vatBp ?? 0 })),
    invoice: { totalHtCents: orig.totalHtCents ?? 0, byRate: invoiceRates },
    credited: await creditedTotals(tx, invoiceId),
    creditsEverything,
    chargesVat,
  });
  // Avoir d'une facture de solde : les lignes portent les travaux, les totaux le net. Ce que l'avoir ne crédite pas des
  // lignes choisies a été réglé par les acomptes : rappelé à part sur le PDF.
  let coveredByDeposits: FrozenInvoice["coveredByDeposits"];
  if (orig.kind === "FACTURE" && (await frozenDeductions(tx, invoiceId)).length > 0) {
    const gross = documentTotals(
      wanted.map((w) => ({ qtyMilli: w.qtyMilli, unitPriceCents: w.line.unitPriceCents, vatBp: w.line.vatBp ?? 0 })),
      { chargesVat },
    );
    const ht = gross.totalHtCents - totals.totalHtCents;
    const vat = gross.totalVatCents - totals.totalVatCents;
    if (ht + vat > 0) coveredByDeposits = { totalHtCents: ht, totalVatCents: vat, totalTtcCents: ht + vat };
  }

  const [avoir] = await tx
    .insert(invoices)
    .values({
      organizationId: ORG,
      kind: "AVOIR",
      clientId: orig.clientId,
      creditedInvoiceId: invoiceId,
      site: orig.site,
      operationDate: orig.operationDate,
      purchaseOrder: orig.purchaseOrder,
      paymentDays: orig.paymentDays,
      note: req.reason ?? null,
      createdBy: deps.userId,
    })
    .returning();
  if (!avoir) throw new Error("issueCreditNote : avoir non créé");
  await tx.insert(invoiceLines).values(
    wanted.map((w, position) => ({
      organizationId: ORG,
      invoiceId: avoir.id,
      position,
      catalogItemId: w.line.catalogItemId,
      creditedLineId: w.line.id,
      label: w.line.label,
      unit: w.line.unit,
      qtyMilli: w.qtyMilli,
      unitPriceCents: w.line.unitPriceCents,
      vatCategory: w.line.vatCategory,
      nature: w.line.nature,
      backToStock: w.backToStock,
    })),
  );
  const avoirLines = await loadLines(tx, avoir.id);
  const territory = await orgTerritory(tx);
  const today = localDate(deps.now, territory);
  const r = await emit(tx, {
    inv: avoir,
    lines: avoirLines,
    vatBps: wanted.map((w) => w.line.vatBp ?? 0),
    totals,
    chargesVat,
    today,
    territory,
    credited: { number: orig.number!, issuedOn: orig.issuedOn! },
    clientSnap: orig.clientSnapshot as InvoiceClientSnapshot,
    extra: coveredByDeposits ? { coveredByDeposits } : undefined,
    deps,
    stock: async () => {
      const back = new Map<string, number>();
      for (const l of avoirLines) if (l.backToStock && l.catalogItemId) back.set(l.catalogItemId.toLowerCase(), (back.get(l.catalogItemId.toLowerCase()) ?? 0) + l.qtyMilli);
      for (const itemId of lockOrder(back.keys())) await move(tx, { itemId, kind: "RETOUR_CLIENT", qtyMilli: back.get(itemId)!, source: { kind: "FACTURE", id: avoir.id } });
    },
  });
  // T2.5 (ADR-035) : reste à payer changé ou facture annulée, la relance à valider n'est plus juste.
  await withdrawStaleReminders(tx, invoiceId);
  return { id: avoir.id, ...r };
}

/**
 * « Corriger cette facture » : dans la même transaction, avoir de tout ce qui reste (les articles restants reviennent en
 * stock), puis copie en brouillon des lignes et quantités restantes (même client, même devis), liée à la facture corrigée.
 * Le paiement déjà reçu est reporté à l'émission de la copie (`issueInvoice`).
 */
export async function correctInvoice(tx: Tx, invoiceId: string, deps: CreditDeps): Promise<{ creditNoteNumber: string; draftId: string } | { error: CreditError }> {
  const orig = await lockInvoice(tx, invoiceId);
  if (!orig) return { error: "INTROUVABLE" };
  if (orig.kind === "AVOIR" || orig.status !== "EMISE") return { error: "PAS_UNE_FACTURE_EMISE" };
  if (orig.kind === "ACOMPTE") {
    // Acompte : avoir total, puis brouillon d'acompte au même mode (même montant), lié à l'acompte corrigé.
    const credit = await issueCreditNote(tx, invoiceId, { mode: "TOUT", backToStock: false, reason: `Correction de la facture ${orig.number}` }, deps);
    if ("error" in credit) return credit;
    const [copy] = await tx
      .insert(invoices)
      .values({
        organizationId: ORG,
        kind: "ACOMPTE",
        clientId: orig.clientId,
        quoteId: orig.quoteId,
        correctsInvoiceId: invoiceId,
        site: orig.site,
        operationDate: orig.operationDate,
        purchaseOrder: orig.purchaseOrder,
        paymentDays: orig.paymentDays,
        note: orig.note,
        depositMode: orig.depositMode,
        depositValue: orig.depositValue,
        createdBy: deps.userId,
      })
      .returning({ id: invoices.id });
    if (!copy) throw new Error("correctInvoice : copie d'acompte non créée");
    return { creditNoteNumber: credit.number, draftId: copy.id };
  }
  const lines = await loadLines(tx, invoiceId);
  const done = await creditedByLine(tx, invoiceId);
  const remaining = lines.map((l) => ({ l, qty: l.qtyMilli - (done.get(l.id) ?? 0) })).filter((x) => x.qty > 0);
  const credit = await issueCreditNote(tx, invoiceId, { mode: "TOUT", backToStock: true, reason: `Correction de la facture ${orig.number}` }, deps);
  if ("error" in credit) return credit;
  const [copy] = await tx
    .insert(invoices)
    .values({
      organizationId: ORG,
      kind: "FACTURE",
      clientId: orig.clientId,
      quoteId: orig.quoteId,
      correctsInvoiceId: invoiceId,
      site: orig.site,
      operationDate: orig.operationDate,
      purchaseOrder: orig.purchaseOrder,
      paymentDays: orig.paymentDays,
      note: orig.note,
      createdBy: deps.userId,
    })
    .returning({ id: invoices.id });
  if (!copy) throw new Error("correctInvoice : copie non créée");
  await insertLines(
    tx,
    copy.id,
    remaining.map(({ l, qty }) => ({ catalogItemId: l.catalogItemId, label: l.label, unit: l.unit, qtyMilli: qty, unitPriceCents: l.unitPriceCents, vatCategory: l.vatCategory as VatCategory, nature: l.nature })),
  );
  return { creditNoteNumber: credit.number, draftId: copy.id };
}

/**
 * Copie corrigée émise : ce que le client avait payé sur la facture corrigée y est reporté (annulation sur l'ancienne,
 * paiement de même date et même moyen sur la nouvelle), avec le journal. Même transaction que l'émission.
 */
async function carryPayments(tx: Tx, fromId: string, toId: string, toNumber: string): Promise<void> {
  const [from] = await tx.select({ number: invoices.number }).from(invoices).where(eq(invoices.id, fromId));
  const all = await tx.select().from(invoicePayments).where(eq(invoicePayments.invoiceId, fromId)).orderBy(asc(invoicePayments.createdAt));
  const cancelled = new Set(all.flatMap((p) => (p.cancelsPaymentId ? [p.cancelsPaymentId] : [])));
  for (const p of all) {
    if (p.cancelsPaymentId || cancelled.has(p.id)) continue;
    const [c] = await tx
      .insert(invoicePayments)
      .values({ organizationId: ORG, invoiceId: fromId, paidOn: p.paidOn, method: p.method, amountCents: p.amountCents, cancelsPaymentId: p.id, note: `Reporté sur ${toNumber}`, createdBy: USER })
      .returning({ id: invoicePayments.id });
    const [n] = await tx
      .insert(invoicePayments)
      .values({ organizationId: ORG, invoiceId: toId, paidOn: p.paidOn, method: p.method, amountCents: p.amountCents, note: `Reporté de ${from?.number ?? ""}`, createdBy: USER })
      .returning({ id: invoicePayments.id });
    await tx.insert(auditLogs).values([
      { organizationId: ORG, userId: USER, action: "INVOICE_PAYMENT_CANCELLED", entityType: "INVOICE_PAYMENT", entityId: c!.id },
      { organizationId: ORG, userId: USER, action: "INVOICE_PAYMENT_RECORDED", entityType: "INVOICE_PAYMENT", entityId: n!.id },
    ]);
    // T2.4 étape 2 (ADR-031) : un paiement pointé sur le relevé emporte son pointage.
    await moveMatchToPayment(tx, p.id, n!.id);
  }
}

/** Dernier envoi réussi de la facture ou de l'avoir par email : date de fin et destinataire figés dans l'action. */
export async function lastInvoiceEmail(tx: Tx, invoiceId: string): Promise<{ to: string; at: string } | null> {
  const [r] = await tx
    .select({ to: sql<string>`${pendingActions.payload}->>'to'`, at: pendingActions.updatedAt })
    .from(pendingActions)
    .where(and(eq(pendingActions.kind, "INVOICE_EMAIL"), eq(pendingActions.status, "DONE"), sql`${pendingActions.payload}->>'invoiceId' = ${invoiceId}`))
    .orderBy(desc(pendingActions.updatedAt))
    .limit(1);
  return r ? { to: r.to, at: r.at.toISOString() } : null;
}

/** Le PDF tel qu'il a été émis : ses octets sont ceux dont l'empreinte est au journal. */
export async function getInvoicePdf(tx: Tx, id: string): Promise<{ number: string; kind: InvoiceKind; status: string; pdf: Buffer; sha256: string } | null> {
  const [r] = await tx
    .select({ number: invoices.number, kind: invoices.kind, status: invoices.status, sha256: invoiceDocuments.sha256 })
    .from(invoiceDocuments)
    .innerJoin(invoices, eq(invoices.id, invoiceDocuments.invoiceId))
    .where(eq(invoiceDocuments.invoiceId, id));
  if (!r || !r.number) return null;
  const pdf = await invoicePdfs.get(tx, id);
  return pdf ? { number: r.number, kind: r.kind, status: r.status, pdf, sha256: r.sha256 } : null;
}
