import { and, asc, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import {
  documentTotals,
  invoiceBalance,
  invoiceState,
  operationDateValid,
  type ClientDto,
  type InvoiceDetailDto,
  type InvoiceDraftInput,
  type InvoiceKind,
  type InvoiceListItemDto,
  type InvoiceStatus,
  type IssueBlocker,
  type IssueReminder,
  type LineNature,
  type VatCategory,
} from "@timbak/shared";
import { getInvoiceSettings } from "./invoice-settings.js";
import type { Tx } from "./org-context.js";
import { getClient, vatContext, type VatContext } from "./quotes.js";
import { catalogItems, clients, invoiceDocuments, invoiceLines, invoicePayments, invoiceVatTotals, invoices, organizations, quoteLines, quotes } from "./schema/index.js";

/*
 * Factures et avoirs (T2.3, ADR-028), partie brouillons et lecture. Toujours appelé dans `withOrgContext` : la RLS
 * limite à l'entreprise et au dirigeant (ou à une tâche de fond). Les calculs viennent de `@timbak/shared` ; la base
 * fige une facture émise (déclencheur `invoices_freeze`).
 */

const ORG = sql`nullif(current_setting('app.org_id', true), '')::uuid`;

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
  const [i] = await tx.select({ status: invoices.status }).from(invoices).where(eq(invoices.id, id)).for("update");
  if (!i) return "INTROUVABLE";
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
export async function liveInvoiceForQuote(tx: Tx, quoteId: string): Promise<string | null> {
  const rows = await tx.execute<{ id: string }>(sql`
    SELECT i.id FROM invoices i
    WHERE i.quote_id = ${quoteId} AND i.kind = 'FACTURE'
      AND (i.status = 'BROUILLON' OR EXISTS (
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
async function figures(tx: Tx, ids: string[]): Promise<Map<string, { creditedTtcCents: number; paidCents: number; lastPaidOn: string | null; lastCreditNote: string | null }>> {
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
  if (!client || !client.kind || !client.addressLine1 || !client.postalCode || !client.city) out.push("CLIENT_INCOMPLET");
  if (!vat.settings || (vat.settings.chargesVat && lines.some((l) => !vat.rates.has(l.vatCategory as VatCategory)))) out.push("TAUX_NON_CONFIRMES");
  const settings = await getInvoiceSettings(tx);
  if (vat.settings?.chargesVat && !settings.vatNumberConfirmed) out.push("TVA_NUMERO_MANQUANT");
  const [org] = await tx.select({ legalName: organizations.legalName, a: organizations.addressLine1, p: organizations.postalCode, c: organizations.city, form: organizations.legalFormCode }).from(organizations);
  if (org?.form?.startsWith("5") && !settings.shareCapitalCents) out.push("CAPITAL_MANQUANT");
  if (lines.length === 0) out.push("AUCUNE_LIGNE");
  if (!inv.operationDate || !operationDateValid(inv.operationDate, today)) out.push("DATE_TRAVAUX_INVALIDE");
  if (!org?.legalName || !org.a || !org.p || !org.c) out.push("IDENTITE_MANQUANTE");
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

export async function getInvoice(tx: Tx, id: string, today: string): Promise<InvoiceDetailDto | null> {
  const [inv] = await tx.select().from(invoices).where(eq(invoices.id, id));
  if (!inv) return null;
  const lines = await loadLines(tx, id);
  const draft = inv.status === "BROUILLON";
  const live = inv.clientId ? await getClient(tx, inv.clientId) : null;
  // Facture émise : le client tel qu'il a été figé à l'émission (comme le PDF), jamais la fiche actuelle.
  const snap = draft ? null : (inv.clientSnapshot as Partial<ClientDto> | null);
  const client: ClientDto | null = snap && live ? { ...live, ...snap, id: live.id, archived: live.archived } : live;
  const f = (await figures(tx, [id])).get(id)!;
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
  if (draft) {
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
  } else {
    lineViews = lines.map((l) => ({ vatBp: l.vatBp, lineTotalCents: l.lineTotalCents ?? 0 }));
    byRate = (await tx.select().from(invoiceVatTotals).where(eq(invoiceVatTotals.invoiceId, id)).orderBy(desc(invoiceVatTotals.vatBp))).map((r) => ({ vatBp: r.vatBp, baseCents: r.baseCents, vatCents: r.vatCents }));
    ht = inv.totalHtCents ?? 0;
    tva = inv.totalVatCents ?? 0;
    ttc = inv.totalTtcCents ?? 0;
    chargesVat = inv.chargesVat ?? true;
    vatKnown = true;
  }
  const issuedFacture = !draft && inv.kind === "FACTURE";
  const credited = issuedFacture ? await creditedByLine(tx, id) : new Map<string, number>();
  const balance = { totalTtcCents: ttc, creditedTtcCents: f.creditedTtcCents, paidCents: f.paidCents };
  return {
    id: inv.id,
    kind: inv.kind,
    status: inv.status,
    number: inv.number,
    state: issuedFacture ? invoiceState({ ...balance, dueOn: inv.dueOn! }, today) : null,
    client,
    quote: await numberOf(tx, "quote", inv.quoteId),
    creditedInvoice: await numberOf(tx, "invoice", inv.creditedInvoiceId),
    correctsInvoice: await numberOf(tx, "invoice", inv.correctsInvoiceId),
    site: inv.site,
    operationDate: inv.operationDate,
    purchaseOrder: inv.purchaseOrder,
    paymentDays: inv.paymentDays,
    note: inv.note,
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
    lastEmail: null,
    updatedAt: inv.updatedAt.toISOString(),
  };
}

/** 200 factures et avoirs au plus, les plus récents d'abord. Le total d'un brouillon est calculé aux taux de sa date des travaux. */
export async function listInvoices(tx: Tx, today: string): Promise<InvoiceListItemDto[]> {
  const rows = await tx
    .select({ i: invoices, clientName: clients.name })
    .from(invoices)
    .leftJoin(clients, eq(clients.id, invoices.clientId))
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
  const issued = rows.filter((r) => r.i.status === "EMISE" && r.i.kind === "FACTURE").map((r) => r.i.id);
  const figs = await figures(tx, issued);
  const creditedNumbers = new Map<string, string | null>();
  const creditedIds = [...new Set(rows.flatMap((r) => (r.i.creditedInvoiceId ? [r.i.creditedInvoiceId] : [])))];
  if (creditedIds.length) for (const c of await tx.select({ id: invoices.id, number: invoices.number }).from(invoices).where(inArray(invoices.id, creditedIds))) creditedNumbers.set(c.id, c.number);

  const out: InvoiceListItemDto[] = [];
  for (const { i, clientName } of rows) {
    let total = i.totalTtcCents ?? 0;
    if (i.status === "BROUILLON") {
      const d = i.operationDate && i.operationDate <= today ? i.operationDate : today;
      total = draftTotals(draftLines.filter((l) => l.invoiceId === i.id), await vatAt(d)).totals.totalTtcCents;
    }
    const f = figs.get(i.id);
    const state = f ? invoiceState({ totalTtcCents: total, creditedTtcCents: f.creditedTtcCents, paidCents: f.paidCents, dueOn: i.dueOn! }, today) : null;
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
      cancelledBy: state === "ANNULEE_PAR_AVOIR" ? (f?.lastCreditNote ?? null) : null,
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

