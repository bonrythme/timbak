import {
  TERRITORY_TIMEZONE,
  localDate,
  outgoingLabel,
  paymentShares,
  recetteParts,
  REPORTING_START,
  reportingFloor,
  reportingPeriods,
  reportScope,
  vatRegimeFor,
  splitByNature,
  type InvoiceKind,
  type LineNature,
  type NaturePart,
  type PaymentItem,
  type ReportScope,
  type Territory,
  type TransactionItem,
} from "@timbak/shared";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { outgoingForInvoices } from "./einvoice-outgoing.js";
import { getInvoiceSettings } from "./invoice-settings.js";
import type { Tx } from "./org-context.js";
import { orgTerritory } from "./quotes.js";
import { auditLogs, einvoiceConnections, einvoicePlatformReportings, einvoiceReportItems, einvoiceReports, organizationTaxSettings } from "./schema/index.js";

/*
 * Déclarations à l'administration par la plateforme (T2.4 étape 3c, ADR-034) : éléments pas encore déclarés, lus
 * depuis les copies figées (factures, recettes, paiements), et file des envois. Chaque élément n'est rattaché qu'à un
 * envoi par sorte (contrainte unique) : jamais déclaré deux fois. Les montants sont calculés par `@timbak/shared`.
 * Toutes les fonctions travaillent dans la transaction de l'appelant (dirigeant ou tâche de fond de l'entreprise).
 */

const ORG = sql`nullif(current_setting('app.org_id', true), '')::uuid`;

export type ReportKind = "TRANSACTIONS" | "PAIEMENTS";
export type ReportSource = "FACTURE" | "RECETTE" | "PAIEMENT" | "ANNULATION_PAIEMENT" | "REMBOURSEMENT";
export type ReportState = "EN_ATTENTE" | "INCERTAIN" | "ENVOYE" | "REFUSE";
export type ReviewReason = "ETRANGER" | "PROFESSIONNEL" | "TYPE_A_PRECISER" | "CODE_POSTAL_A_COMPLETER" | "MONTANTS_A_VERIFIER";

export interface PendingTransaction {
  source: "FACTURE" | "RECETTE";
  sourceId: string;
  day: string;
  parts: TransactionItem[];
}
export interface PendingPayment {
  source: "PAIEMENT" | "ANNULATION_PAIEMENT" | "RECETTE" | "REMBOURSEMENT";
  sourceId: string;
  day: string;
  parts: PaymentItem[];
}
export interface ReviewItem {
  invoiceId: string;
  number: string;
  day: string;
  reason: ReviewReason;
}
export interface PendingReportItems {
  transactions: PendingTransaction[];
  payments: PendingPayment[];
  toReview: ReviewItem[];
}

const EMPTY = (): PendingReportItems => ({ transactions: [], payments: [], toReview: [] });

interface InvoiceInfo {
  id: string;
  kind: InvoiceKind;
  number: string;
  issuedOn: string;
  creditedId: string | null;
  /** MONTANTS_A_VERIFIER : totaux figés impossibles à répartir (revue C2) ; montrée « à regarder », jamais perdue. */
  scope: ReportScope | "MONTANTS_A_VERIFIER";
  debits: boolean;
  parts: NaturePart[];
}

/** Première activation du branchement, en date locale (null : jamais branché). */
async function firstActiveOn(tx: Tx, territory: Territory): Promise<string | null> {
  const r = await tx.execute<{ at: Date | string }>(sql`select activated_at as at from einvoice_connections where organization_id = ${ORG} order by activated_at limit 1`);
  return r[0] ? localDate(new Date(r[0].at), territory) : null;
}

/** Éléments déjà rattachés à un envoi, par sorte et source : « KIND|SOURCE|id ». */
/** Éléments déjà rattachés à un envoi (`all`), et ceux dont l'envoi est parti (`sent`). */
async function attached(tx: Tx, ids: string[]): Promise<{ all: Set<string>; sent: Set<string> }> {
  if (ids.length === 0) return { all: new Set(), sent: new Set() };
  const rows = await tx
    .select({ kind: einvoiceReportItems.kind, source: einvoiceReportItems.source, id: einvoiceReportItems.sourceId, state: einvoiceReports.state })
    .from(einvoiceReportItems)
    .innerJoin(einvoiceReports, eq(einvoiceReports.id, einvoiceReportItems.reportId))
    .where(inArray(einvoiceReportItems.sourceId, ids));
  const key = (r: (typeof rows)[number]) => `${r.kind}|${r.source}|${r.id}`;
  return { all: new Set(rows.map(key)), sent: new Set(rows.filter((r) => r.state === "ENVOYE").map(key)) };
}

/** Factures émises : type, client (copie figée, complétée par la fiche pour un champ vide), parts par nature et taux. */
async function loadInvoices(tx: Tx, ids: string[], territory: Territory): Promise<Map<string, InvoiceInfo>> {
  const out = new Map<string, InvoiceInfo>();
  if (ids.length === 0) return out;
  const list = sql.join(
    ids.map((i) => sql`${i}::uuid`),
    sql`, `,
  );
  const rows = await tx.execute<{
    id: string;
    kind: InvoiceKind;
    number: string;
    issued_on: string;
    credited_invoice_id: string | null;
    total_ht_cents: string;
    snap_kind: string | null;
    snap_cp: string | null;
    snap_country: string | null;
    fiche_kind: string | null;
    fiche_cp: string | null;
    debits: boolean;
  }>(sql`select i.id, i.kind, i.number, i.issued_on::text, i.credited_invoice_id, i.total_ht_cents::text,
      i.client_snapshot->>'kind' as snap_kind, nullif(trim(i.client_snapshot->>'postalCode'), '') as snap_cp, i.client_snapshot->>'country' as snap_country,
      c.kind::text as fiche_kind, nullif(trim(c.postal_code), '') as fiche_cp,
      coalesce(i.mentions_snapshot->>'vatOnDebits', '') <> '' as debits
    from invoices i left join clients c on c.id = i.client_id
    where i.status = 'EMISE' and i.id in (${list})`);
  const rates = await tx.execute<{ invoice_id: string; vat_bp: number; base: string; vat: string }>(
    sql`select invoice_id, vat_bp, base_cents::text as base, vat_cents::text as vat from invoice_vat_totals where invoice_id in (${list}) order by vat_bp desc`,
  );
  const lines = await tx.execute<{ invoice_id: string; vat_bp: number | null; nature: LineNature; total: string | null }>(
    sql`select invoice_id, vat_bp, nature::text as nature, line_total_cents::text as total from invoice_lines where invoice_id in (${list}) order by position`,
  );
  const rejected = await outgoingForInvoices(tx, [...new Set([...ids, ...rows.flatMap((r) => (r.credited_invoice_id ? [r.credited_invoice_id] : []))])]);
  const isRejected = (id: string | null) => {
    const o = id ? rejected.get(id) : undefined;
    return o ? outgoingLabel(o.state, o.codes) === "REJETEE" : false;
  };
  for (const r of rows) {
    const rr = rates.filter((x) => x.invoice_id === r.id).map((x) => ({ vatBp: x.vat_bp, htCents: Number(x.base), vatCents: Number(x.vat) }));
    const noRates = rr.length === 0;
    const ll = lines.filter((x) => x.invoice_id === r.id).map((x) => ({ vatBp: noRates ? 0 : (x.vat_bp ?? 0), nature: x.nature, htCents: Number(x.total ?? 0) }));
    const kind = (r.snap_kind ?? r.fiche_kind) as "PARTICULIER" | "PROFESSIONNEL" | null;
    let scope: InvoiceInfo["scope"] = reportScope({
      orgTerritory: territory,
      clientKind: kind === "PARTICULIER" || kind === "PROFESSIONNEL" ? kind : null,
      clientCountry: r.snap_country ?? "FR",
      clientPostalCode: r.snap_cp ?? r.fiche_cp,
      platformRejected: isRejected(r.id) || isRejected(r.credited_invoice_id),
    });
    let parts: NaturePart[] = [];
    try {
      parts = splitByNature(noRates ? [{ vatBp: 0, htCents: Number(r.total_ht_cents), vatCents: 0 }] : rr, ll);
    } catch {
      if (scope === "DECLAREE") scope = "MONTANTS_A_VERIFIER";
    }
    out.set(r.id, { id: r.id, kind: r.kind, number: r.number, issuedOn: r.issued_on, creditedId: r.credited_invoice_id, scope, debits: r.debits, parts });
  }
  return out;
}

const sign = (parts: NaturePart[], s: 1 | -1) => parts.map((p) => ({ ...p, htCents: s * p.htCents + 0, vatCents: s * p.vatCents + 0 }));
const at = (day: string, parts: NaturePart[]): TransactionItem[] => parts.map((p) => ({ day, ...p }));
const shares = (inv: InvoiceInfo, amount: number, day: string): PaymentItem[] =>
  paymentShares(amount, { kind: inv.kind, parts: inv.parts }).map((s) => ({ day, vatBp: s.vatBp, amountCents: s.amountCents }));
const payable = (inv: InvoiceInfo | undefined): inv is InvoiceInfo => inv !== undefined && inv.scope === "DECLAREE" && !inv.debits;

/**
 * Éléments à déclarer : datés à partir du plancher et avant `today` (date locale), pas encore rattachés.
 * Une annulation (de paiement ou de recette) n'est déclarée que si l'élément annulé l'a été ; annulés tous deux avant
 * l'envoi, aucun ne part. Rien sans branchement, ni pour une entreprise de Guyane ou de Mayotte.
 */
export async function pendingReportItems(tx: Tx, today: string): Promise<PendingReportItems> {
  const territory = await orgTerritory(tx);
  if (territory === "GUYANE" || territory === "MAYOTTE") return EMPTY();
  const floor = reportingFloor(await firstActiveOn(tx, territory));
  if (!floor || floor >= today) return EMPTY();
  const tz = TERRITORY_TIMEZONE[territory];
  const noted = sql`(created_at at time zone ${tz})::date`;
  const inRange = (col: ReturnType<typeof sql>) => sql`${col} >= ${floor}::date and ${col} < ${today}::date`;

  const invRows = await tx.execute<{ id: string }>(sql`select id from invoices where organization_id = ${ORG} and status = 'EMISE' and ${inRange(sql`issued_on`)}`);
  // Paiements : un paiement à sa date, une annulation au jour où elle est notée ; « annulé » : il existe une annulation.
  const payRows = await tx.execute<{ id: string; invoice_id: string; cancels: string | null; day: string; amount: string; cancelled: boolean }>(sql`
    select p.id, p.invoice_id, p.cancels_payment_id as cancels, (case when p.cancels_payment_id is null then p.paid_on else (p.created_at at time zone ${tz})::date end)::text as day,
      p.amount_cents::text as amount, exists (select 1 from invoice_payments c where c.cancels_payment_id = p.id) as cancelled
    from invoice_payments p
    where p.organization_id = ${ORG} and ((p.cancels_payment_id is null and ${inRange(sql`p.paid_on`)}) or (p.cancels_payment_id is not null and ${inRange(sql`(p.created_at at time zone ${tz})::date`)}))`);
  const recRows = await tx.execute<{
    id: string;
    kind: "RECETTE" | "REMBOURSEMENT";
    invoice_id: string | null;
    cancels: string | null;
    day: string;
    amount: string;
    nature: LineNature;
    vat_bp: number | null;
    cancelled: boolean;
  }>(sql`
    select r.id, r.kind::text as kind, r.invoice_id, r.cancels_entry_id as cancels, (case when r.cancels_entry_id is null then r.received_on else ${noted} end)::text as day,
      r.amount_cents::text as amount, r.nature::text as nature, r.vat_bp, exists (select 1 from receipt_entries c where c.cancels_entry_id = r.id) as cancelled
    from receipt_entries r
    where r.organization_id = ${ORG} and ((r.cancels_entry_id is null and ${inRange(sql`r.received_on`)}) or (r.cancels_entry_id is not null and ${inRange(noted)}))`);

  // Paiements annulés : on relit le paiement d'origine (montant, facture) pour l'annulation.
  const originals = new Map<string, { invoice_id: string; amount: string }>();
  const origIds = payRows.flatMap((p) => (p.cancels ? [p.cancels] : []));
  if (origIds.length > 0) {
    const o = await tx.execute<{ id: string; invoice_id: string; amount: string }>(
      sql`select id, invoice_id, amount_cents::text as amount from invoice_payments where id in (${sql.join(
        origIds.map((i) => sql`${i}::uuid`),
        sql`, `,
      )})`,
    );
    for (const x of o) originals.set(x.id, x);
  }
  const recOrigIds = recRows.flatMap((r) => (r.cancels ? [r.cancels] : []));
  const recOriginals = new Map<string, { invoice_id: string | null }>();
  if (recOrigIds.length > 0) {
    const o = await tx.execute<{ id: string; invoice_id: string | null }>(
      sql`select id, invoice_id from receipt_entries where id in (${sql.join(
        recOrigIds.map((i) => sql`${i}::uuid`),
        sql`, `,
      )})`,
    );
    for (const x of o) recOriginals.set(x.id, x);
  }

  const invoiceIds = [
    ...new Set([
      ...invRows.map((r) => r.id),
      ...payRows.map((p) => p.invoice_id),
      ...recRows.flatMap((r) => (r.invoice_id ? [r.invoice_id] : [])),
      ...[...recOriginals.values()].flatMap((r) => (r.invoice_id ? [r.invoice_id] : [])),
    ]),
  ];
  const invs = await loadInvoices(tx, invoiceIds, territory);
  const done = await attached(tx, [...invRows.map((r) => r.id), ...payRows.flatMap((p) => [p.id, ...(p.cancels ? [p.cancels] : [])]), ...recRows.flatMap((r) => [r.id, ...(r.cancels ? [r.cancels] : [])])]);
  const has = (k: ReportKind, s: ReportSource, id: string) => done.all.has(`${k}|${s}|${id}`);
  // Une annulation ne part qu'une fois l'élément annulé parti : jamais un négatif seul si son original est refusé,
  // en attente ou incertain (revue I4).
  const sentOk = (k: ReportKind, s: ReportSource, id: string) => done.sent.has(`${k}|${s}|${id}`);
  const orgDebits = (await getInvoiceSettings(tx)).vatOnDebits;
  const out = EMPTY();

  // Ventes : factures, acomptes, soldes et avoirs.
  for (const r of invRows) {
    const inv = invs.get(r.id);
    if (!inv || has("TRANSACTIONS", "FACTURE", inv.id)) continue;
    if (inv.scope === "DECLAREE") {
      if (inv.parts.length > 0) out.transactions.push({ source: "FACTURE", sourceId: inv.id, day: inv.issuedOn, parts: at(inv.issuedOn, sign(inv.parts, inv.kind === "AVOIR" ? -1 : 1)) });
      continue;
    }
    if (inv.scope === "AUCUNE") continue;
    if (inv.scope === "PROFESSIONNEL") {
      const o = (await outgoingForInvoices(tx, [inv.id])).get(inv.id);
      const label = o ? outgoingLabel(o.state, o.codes) : null;
      if (label !== null && label !== "PAS_ENVOYEE") continue;
    }
    out.toReview.push({ invoiceId: inv.id, number: inv.number, day: inv.issuedOn, reason: inv.scope });
  }

  // Encaissements de factures.
  for (const p of payRows) {
    if (p.cancels === null) {
      if (p.cancelled || has("PAIEMENTS", "PAIEMENT", p.id)) continue;
      const inv = invs.get(p.invoice_id);
      if (!payable(inv)) continue;
      const parts = shares(inv, Number(p.amount), p.day);
      if (parts.length > 0) out.payments.push({ source: "PAIEMENT", sourceId: p.id, day: p.day, parts });
    } else {
      if (has("PAIEMENTS", "ANNULATION_PAIEMENT", p.id) || !sentOk("PAIEMENTS", "PAIEMENT", p.cancels)) continue;
      const orig = originals.get(p.cancels);
      const inv = orig ? invs.get(orig.invoice_id) : undefined;
      if (!orig || !inv) continue;
      const parts = shares(inv, -Number(orig.amount), p.day);
      if (parts.length > 0) out.payments.push({ source: "ANNULATION_PAIEMENT", sourceId: p.id, day: p.day, parts });
    }
  }

  // Livre des recettes : recettes sans facture (vente + encaissement) et remboursements (encaissement négatif).
  for (const r of recRows) {
    const amount = Number(r.amount);
    if (r.kind === "RECETTE") {
      const s: 1 | -1 = r.cancels ? -1 : 1;
      const txOk = r.cancels ? !has("TRANSACTIONS", "RECETTE", r.id) && sentOk("TRANSACTIONS", "RECETTE", r.cancels) : !r.cancelled && !has("TRANSACTIONS", "RECETTE", r.id);
      if (txOk) out.transactions.push({ source: "RECETTE", sourceId: r.id, day: r.day, parts: at(r.day, recetteParts(s * amount, r.vat_bp, r.nature)) });
      const payOk = r.cancels ? !has("PAIEMENTS", "RECETTE", r.id) && sentOk("PAIEMENTS", "RECETTE", r.cancels) : !r.cancelled && !has("PAIEMENTS", "RECETTE", r.id) && r.nature === "SERVICE" && !orgDebits;
      if (payOk) out.payments.push({ source: "RECETTE", sourceId: r.id, day: r.day, parts: [{ day: r.day, vatBp: r.vat_bp ?? 0, amountCents: s * amount }] });
      continue;
    }
    // Remboursement au client : la part prestations de la facture, en négatif ; son annulation en positif.
    if (has("PAIEMENTS", "REMBOURSEMENT", r.id)) continue;
    if (r.cancels) {
      if (!sentOk("PAIEMENTS", "REMBOURSEMENT", r.cancels)) continue;
      const inv = invs.get(recOriginals.get(r.cancels)?.invoice_id ?? r.invoice_id ?? "");
      if (!inv) continue;
      const parts = shares(inv, amount, r.day);
      if (parts.length > 0) out.payments.push({ source: "REMBOURSEMENT", sourceId: r.id, day: r.day, parts });
    } else {
      if (r.cancelled) continue;
      const inv = invs.get(r.invoice_id ?? "");
      if (!payable(inv)) continue;
      const parts = shares(inv, -amount, r.day);
      if (parts.length > 0) out.payments.push({ source: "REMBOURSEMENT", sourceId: r.id, day: r.day, parts });
    }
  }

  const byDay = <T extends { day: string; sourceId: string }>(a: T, b: T) => a.day.localeCompare(b.day) || a.sourceId.localeCompare(b.sourceId);
  out.transactions.sort(byDay);
  out.payments.sort(byDay);
  out.toReview.sort((a, b) => a.day.localeCompare(b.day) || a.number.localeCompare(b.number));
  return out;
}

// ---------------------------------------------------------------- Envois

/** Nouvel envoi (« en attente ») et rattachement de ses éléments. `days` : totaux par jour pour l'écran. */
export async function createReport(
  tx: Tx,
  kind: ReportKind,
  payload: unknown[],
  days: { day: string; cents: number }[],
  items: { source: ReportSource; sourceId: string; day: string }[],
): Promise<string> {
  const [r] = await tx
    .insert(einvoiceReports)
    .values({ organizationId: ORG, kind, state: "EN_ATTENTE", payload, days })
    .returning({ id: einvoiceReports.id });
  for (let i = 0; i < items.length; i += 500) {
    await tx.insert(einvoiceReportItems).values(items.slice(i, i + 500).map((x) => ({ organizationId: ORG, reportId: r!.id, kind, source: x.source, sourceId: x.sourceId, day: x.day })));
  }
  return r!.id;
}

export interface ClaimedDeclaration {
  id: string;
  kind: ReportKind;
  payload: unknown[];
}

/** Réclame un envoi en attente : « incertain » avant l'appel (jamais rejoué seul). null s'il n'est plus en attente. */
export async function claimReport(tx: Tx, id: string, now: Date): Promise<ClaimedDeclaration | null> {
  const [r] = await tx
    .update(einvoiceReports)
    .set({ state: "INCERTAIN", attempts: sql`${einvoiceReports.attempts} + 1`, claimedAt: now })
    .where(and(eq(einvoiceReports.id, id), eq(einvoiceReports.state, "EN_ATTENTE")))
    .returning({ id: einvoiceReports.id, kind: einvoiceReports.kind, payload: einvoiceReports.payload });
  return r ? { id: r.id, kind: r.kind, payload: r.payload as unknown[] } : null;
}

export type DeclarationOutcome = { state: "ENVOYE"; ids: number[] } | { state: "REFUSE"; failure: string } | { state: "EN_ATTENTE" };

/** Tranche un envoi incertain. `EN_ATTENTE` : l'appel n'est pas parti (ou rien retrouvé), il repartira. */
export async function settleReport(tx: Tx, id: string, o: DeclarationOutcome, now: Date): Promise<"OK" | "DEJA_TRANCHE"> {
  const set =
    o.state === "ENVOYE"
      ? { state: "ENVOYE" as const, platformIds: o.ids, settledAt: now }
      : o.state === "REFUSE"
        ? { state: "REFUSE" as const, failure: o.failure.replace(/[\p{Cc}]/gu, " ").trim().slice(0, 300) || "Refusé par la plateforme.", settledAt: now }
        : { state: "EN_ATTENTE" as const, claimedAt: null };
  const r = await tx
    .update(einvoiceReports)
    .set(set)
    .where(and(eq(einvoiceReports.id, id), eq(einvoiceReports.state, "INCERTAIN")))
    .returning({ id: einvoiceReports.id, kind: einvoiceReports.kind });
  if (r.length === 0) return "DEJA_TRANCHE";
  if (o.state === "ENVOYE") await tx.insert(auditLogs).values({ organizationId: ORG, userId: null, action: "EINVOICE_REPORT_SENT", entityType: "EINVOICE_REPORT", entityId: id });
  return "OK";
}

/** Envois en attente (à réclamer) et incertains (à trancher), du plus ancien au plus récent. */
export async function openReports(tx: Tx): Promise<{ id: string; kind: ReportKind; state: "EN_ATTENTE" | "INCERTAIN"; payload: unknown[]; claimedAt: Date | null }[]> {
  const rows = await tx
    .select({ id: einvoiceReports.id, kind: einvoiceReports.kind, state: einvoiceReports.state, payload: einvoiceReports.payload, claimedAt: einvoiceReports.claimedAt })
    .from(einvoiceReports)
    .where(inArray(einvoiceReports.state, ["EN_ATTENTE", "INCERTAIN"]))
    .orderBy(einvoiceReports.createdAt);
  return rows.map((r) => ({ ...r, state: r.state as "EN_ATTENTE" | "INCERTAIN", payload: r.payload as unknown[] }));
}

/** Identifiants plateforme déjà enregistrés pour cette sorte (écartés avant de trancher un incertain). */
export async function knownPlatformIds(tx: Tx, kind: ReportKind): Promise<Set<number>> {
  const rows = await tx.execute<{ id: string }>(
    sql`select jsonb_array_elements_text(platform_ids) as id from einvoice_reports where organization_id = ${ORG} and kind = ${kind}::einvoice_report_kind and platform_ids is not null`,
  );
  return new Set(rows.map((r) => Number(r.id)));
}

/** [Réessayer] (dirigeant) : un envoi refusé repart avec le même contenu. Journalisé. */
export async function retryReport(tx: Tx, id: string, userId: string): Promise<"OK" | "INTROUVABLE" | "PAS_REFUSE"> {
  const [cur] = await tx.select({ state: einvoiceReports.state }).from(einvoiceReports).where(eq(einvoiceReports.id, id)).for("update");
  if (!cur) return "INTROUVABLE";
  if (cur.state !== "REFUSE") return "PAS_REFUSE";
  await tx.update(einvoiceReports).set({ state: "EN_ATTENTE", failure: null, settledAt: null, claimedAt: null }).where(eq(einvoiceReports.id, id));
  await tx.insert(auditLogs).values({ organizationId: ORG, userId, action: "EINVOICE_REPORT_RETRIED", entityType: "EINVOICE_REPORT", entityId: id });
  return "OK";
}

export interface PlatformReportingInput {
  id: number;
  kind: "transaction" | "payment";
  start: string;
  end: string;
  status: string;
  at: string;
}
const STATUS = /^[a-z]{2,4}:[a-z0-9_-]{1,60}$/;

/** Copie des transmissions lues chez la plateforme ; rend celles qui viennent de passer « refusée ». */
export async function savePlatformReportings(tx: Tx, items: readonly PlatformReportingInput[]): Promise<{ newlyRejected: number[] }> {
  const newlyRejected: number[] = [];
  for (const it of items) {
    if (!STATUS.test(it.status) || !(it.start <= it.end)) continue;
    const at = new Date(it.at);
    const statusAt = Number.isNaN(at.getTime()) ? new Date() : at;
    const kind = it.kind === "transaction" ? "TRANSACTIONS" : "PAIEMENTS";
    const [cur] = await tx.select({ id: einvoicePlatformReportings.id, status: einvoicePlatformReportings.lastStatus }).from(einvoicePlatformReportings).where(eq(einvoicePlatformReportings.platformId, it.id));
    const bad = it.status === "ppf:ereporting-rejected" || it.status === "ppf:ereporting-ack-error";
    if (!cur) {
      await tx.insert(einvoicePlatformReportings).values({ organizationId: ORG, platformId: it.id, kind, startPeriod: it.start, endPeriod: it.end, lastStatus: it.status, statusAt });
      if (bad) newlyRejected.push(it.id);
    } else if (cur.status !== it.status) {
      await tx.update(einvoicePlatformReportings).set({ lastStatus: it.status, statusAt }).where(eq(einvoicePlatformReportings.id, cur.id));
      if (bad) newlyRejected.push(it.id);
    }
  }
  return { newlyRejected };
}

// ---------------------------------------------------------------- Réglages de l'envoi

export interface ReportingSetup {
  connected: boolean;
  territory: Territory;
  chargesVat: boolean;
  vatPeriod: "MENSUELLE" | "TRIMESTRIELLE" | null;
  vatOnDebits: boolean;
  pushedVatRegime: string | null;
  pushedVatOnDebits: boolean | null;
  reportsCursor: number | null;
  firstActiveOn: string | null;
}

/** Ce que la tâche de nuit et l'écran ont besoin de savoir : branchement, rythme de TVA, dernière valeur envoyée. */
export async function reportingSetup(tx: Tx): Promise<ReportingSetup> {
  const territory = await orgTerritory(tx);
  const [c] = await tx
    .select({ state: einvoiceConnections.state, pushedVatRegime: einvoiceConnections.pushedVatRegime, pushedVatOnDebits: einvoiceConnections.pushedVatOnDebits, reportsCursor: einvoiceConnections.reportsCursor })
    .from(einvoiceConnections)
    .limit(1);
  const [s] = await tx
    .select({ chargesVat: organizationTaxSettings.chargesVat, vatPeriod: organizationTaxSettings.vatPeriod })
    .from(organizationTaxSettings)
    .orderBy(desc(organizationTaxSettings.confirmedAt))
    .limit(1);
  const settings = await getInvoiceSettings(tx);
  return {
    connected: c?.state === "ACTIF",
    territory,
    chargesVat: s?.chargesVat === "YES",
    vatPeriod: (s?.vatPeriod as ReportingSetup["vatPeriod"]) ?? null,
    vatOnDebits: settings.vatOnDebits,
    pushedVatRegime: c?.pushedVatRegime ?? null,
    pushedVatOnDebits: c?.pushedVatOnDebits ?? null,
    reportsCursor: c?.reportsCursor ?? null,
    firstActiveOn: await firstActiveOn(tx, territory),
  };
}

/** Dernière valeur de régime de TVA envoyée à la plateforme. */
export async function savePushedVatRegime(tx: Tx, vatRegime: string, vatOnDebits: boolean): Promise<void> {
  await tx.update(einvoiceConnections).set({ pushedVatRegime: vatRegime, pushedVatOnDebits: vatOnDebits });
}

/** Dernière transmission lue chez la plateforme. */
export async function setReportsCursor(tx: Tx, cursor: number): Promise<void> {
  await tx.update(einvoiceConnections).set({ reportsCursor: cursor });
}

/** Plus ancienne transmission dont l'état peut encore changer (relue chaque nuit) ; null s'il n'y en a pas. */
export async function oldestOpenPlatformReporting(tx: Tx): Promise<number | null> {
  const r = await tx.execute<{ id: string | null }>(
    sql`select min(platform_id)::text as id from einvoice_platform_reportings where organization_id = ${ORG}
      and last_status not in ('ppf:ereporting-response-ok', 'ppf:ereporting-rejected', 'ppf:ereporting-ack-error')`,
  );
  return r[0]?.id ? Number(r[0].id) : null;
}

// ---------------------------------------------------------------- « Mes déclarations »

export type ReportsState = "AVANT_DEPART" | "A_JOUR" | "BLOQUE" | "RYTHME_TVA" | "TERRITOIRE" | "NON_BRANCHE";
export type ReportsBlocker = "REFUS_PLATEFORME" | "REFUS_ADMINISTRATION" | "EN_RETARD";
export interface ReportsOverview {
  state: ReportsState;
  blockedBy: ReportsBlocker | null;
  startsOn: string;
  periods: {
    start: string;
    end: string;
    salesCents: number;
    paymentsCents: number;
    status: "EN_COURS" | "TRANSMISE" | "REFUSEE_ADMINISTRATION";
    sendWindow: { from: string; to: string } | null;
    transmittedOn: string | null;
  }[];
  toReview: { invoiceId: string; number: string; reason: ReviewReason }[];
  refusedReports: { id: string }[];
}

const TRANSMITTED = new Set(["ppf:ereporting-ack", "ppf:ereporting-response-ok"]);
const REJECTED = new Set(["ppf:ereporting-rejected", "ppf:ereporting-ack-error"]);
/** Un envoi qui n'est pas parti au bout de ce délai bloque (bandeau et carte d'accueil). */
const STUCK_MS = 2 * 24 * 60 * 60_000;
const REVIEW_MAX = 100;
/** Un refus de l'administration bloque tant que la fin de sa période date de moins de 90 jours (revue I6). */
const ADMIN_REFUSAL_DAYS = 90;

/**
 * « Mes déclarations » : état d'ensemble, périodes avec les montants calculés par Timbak (totaux par jour des envois)
 * et l'état des transmissions lu chez la plateforme, factures à regarder, envois refusés à réessayer.
 */
export async function reportsOverview(tx: Tx, now: Date): Promise<ReportsOverview> {
  const setup = await reportingSetup(tx);
  const today = localDate(now, setup.territory);
  const startsOn = reportingFloor(setup.firstActiveOn) ?? REPORTING_START;
  const empty = (state: ReportsState): ReportsOverview => ({ state, blockedBy: null, startsOn, periods: [], toReview: [], refusedReports: [] });
  if (setup.territory === "GUYANE" || setup.territory === "MAYOTTE") return empty("TERRITOIRE");
  if (!setup.connected) return empty("NON_BRANCHE");
  const regime = vatRegimeFor(setup);
  if (!regime) return empty("RYTHME_TVA");
  if (today < startsOn) return empty("AVANT_DEPART");

  const reports = await tx
    .select({ id: einvoiceReports.id, kind: einvoiceReports.kind, state: einvoiceReports.state, days: einvoiceReports.days })
    .from(einvoiceReports)
    .orderBy(einvoiceReports.createdAt);
  const transmissions = await tx
    .select({ kind: einvoicePlatformReportings.kind, start: einvoicePlatformReportings.startPeriod, end: einvoicePlatformReportings.endPeriod, status: einvoicePlatformReportings.lastStatus, at: einvoicePlatformReportings.statusAt })
    .from(einvoicePlatformReportings);

  const periods = reportingPeriods(regime, startsOn, today).map((p) => {
    const inPeriod = (d: string) => d >= p.start && d <= p.end;
    let sales = 0;
    let payments = 0;
    for (const r of reports) {
      for (const d of r.days as { day: string; cents: number }[]) {
        if (!inPeriod(d.day)) continue;
        if (r.kind === "TRANSACTIONS") sales += d.cents;
        else payments += d.cents;
      }
    }
    const overlapping = transmissions.filter((t) => t.start <= p.end && t.end >= p.start);
    const rejected = overlapping.some((t) => REJECTED.has(t.status));
    const done = overlapping.filter((t) => TRANSMITTED.has(t.status));
    const status = rejected ? ("REFUSEE_ADMINISTRATION" as const) : done.length > 0 && p.end < today ? ("TRANSMISE" as const) : ("EN_COURS" as const);
    const last = done.reduce<Date | null>((m, t) => (m && m > t.at ? m : t.at), null);
    return {
      start: p.start,
      end: p.end,
      salesCents: sales,
      paymentsCents: payments,
      status,
      sendWindow: status === "EN_COURS" ? p.sendWindow : null,
      transmittedOn: status === "TRANSMISE" && last ? localDate(last, setup.territory) : null,
    };
  });

  const refusedReports = reports.filter((r) => r.state === "REFUSE").map((r) => ({ id: r.id }));
  const daysBefore = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) - n * 24 * 60 * 60_000).toISOString().slice(0, 10);
  // Pas parti plus de 2 jours après le jour qu'il déclare (le jour part la nuit suivante) : en retard. Vaut aussi pour
  // une vente ou un encaissement jamais mis dans un envoi (la nuit n'a pas tourné, revue I3).
  const limit = daysBefore(STUCK_MS / (24 * 60 * 60_000));
  const pending = await pendingReportItems(tx, today);
  const late =
    reports.some((r) => (r.state === "EN_ATTENTE" || r.state === "INCERTAIN") && (r.days as { day: string }[]).some((d) => d.day < limit)) ||
    [...pending.transactions, ...pending.payments].some((x) => x.day < limit);
  const recentAdminRefusal = transmissions.some((t) => REJECTED.has(t.status) && t.end >= daysBefore(ADMIN_REFUSAL_DAYS));
  const blockedBy: ReportsBlocker | null = refusedReports.length > 0 ? "REFUS_PLATEFORME" : recentAdminRefusal ? "REFUS_ADMINISTRATION" : late ? "EN_RETARD" : null;
  const toReview = pending.toReview.slice(-REVIEW_MAX).map((r) => ({ invoiceId: r.invoiceId, number: r.number, reason: r.reason }));
  return { state: blockedBy ? "BLOQUE" : "A_JOUR", blockedBy, startsOn, periods, toReview, refusedReports };
}
