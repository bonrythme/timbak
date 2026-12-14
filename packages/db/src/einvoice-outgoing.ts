import { createHash } from "node:crypto";
import { paymentReportDue, type FrozenInvoice, type InvoiceKind, type LineNature } from "@timbak/shared";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { fullyCreditedIds } from "./invoice-deposits.js";
import { withdrawStaleReminders } from "./reminders.js";
import type { Tx } from "./org-context.js";
import { auditLogs, einvoiceConnections, einvoiceInvoiceData, einvoiceOutgoing, einvoiceOutgoingEvents, einvoiceOutgoingFiles, einvoicePaymentReports, invoiceLines, invoicePayments, invoices } from "./schema/index.js";

/*
 * Envoi électronique de nos factures (T2.4 étape 3b, ADR-033) : file des dépôts, fichier officiel, statuts lus,
 * « Encaissée ». Un seul essai vivant par facture, un seul dépôt réussi ; un essai réclamé passe « incertain » avant
 * l'appel et ne se rejoue jamais seul. Les décisions (rapport dû, étiquette) sont dans `@timbak/shared/einvoice`.
 * Toutes les fonctions travaillent dans la transaction de l'appelant (dirigeant ou tâche de fond de l'entreprise).
 */

const ORG = sql`nullif(current_setting('app.org_id', true), '')::uuid`;
const UUID = /^[0-9a-f-]{36}$/i;
const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const CODE = /^[a-z]{2,4}:[a-z0-9_-]{1,60}$/;
const REASON = /^[A-Za-z0-9_]{1,40}$/;
/** Raison montrée quand un dépôt incertain n'a pas été retrouvé chez la plateforme. */
export const NOT_FOUND_FAILURE = "La facture n'est pas arrivée à la plateforme.";

export type OutgoingState = "EN_ATTENTE" | "ANNULE" | "INCERTAIN" | "DEPOSEE" | "PAS_ENVOYEE";

// ---------------------------------------------------------------- Dépôts

/** Copie figée d'une facture émise (écrite à l'émission) : null pour une facture émise avant l'étape 3b. */
export async function getFrozenInvoice(tx: Tx, invoiceId: string): Promise<FrozenInvoice | null> {
  if (!UUID.test(invoiceId)) return null;
  const [r] = await tx.select({ frozen: einvoiceInvoiceData.frozen }).from(einvoiceInvoiceData).where(eq(einvoiceInvoiceData.invoiceId, invoiceId));
  return (r?.frozen as FrozenInvoice | undefined) ?? null;
}

/** Nouvel essai de dépôt d'une facture émise (ou d'un avoir). La facture est verrouillée. */
export async function queueOutgoing(tx: Tx, invoiceId: string, userId: string, executeAt: Date): Promise<{ id: string } | { error: "INTROUVABLE" | "DEJA_DEPOSEE" | "EN_COURS" | "FACTURE_ANNULEE" }> {
  if (!UUID.test(invoiceId)) return { error: "INTROUVABLE" };
  const [inv] = await tx.select({ status: invoices.status, kind: invoices.kind }).from(invoices).where(eq(invoices.id, invoiceId)).for("update");
  if (!inv || inv.status === "BROUILLON") return { error: "INTROUVABLE" };
  // Décision du 14/12 : une facture entièrement annulée par avoir n'est jamais déposée chez le client.
  if (await fullyCancelled(tx, invoiceId, inv.kind)) return { error: "FACTURE_ANNULEE" };
  const live = await tx
    .select({ state: einvoiceOutgoing.state })
    .from(einvoiceOutgoing)
    .where(and(eq(einvoiceOutgoing.invoiceId, invoiceId), inArray(einvoiceOutgoing.state, ["EN_ATTENTE", "INCERTAIN", "DEPOSEE"])));
  if (live.some((r) => r.state === "DEPOSEE")) return { error: "DEJA_DEPOSEE" };
  if (live.length > 0) return { error: "EN_COURS" };
  const [row] = await tx
    .insert(einvoiceOutgoing)
    .values({ organizationId: ORG, invoiceId, state: "EN_ATTENTE", executeAt, requestedBy: userId, requestedAt: new Date() })
    .returning({ id: einvoiceOutgoing.id });
  return { id: row!.id };
}

/** Facture (pas un avoir) dont toutes les quantités sont reprises par des avoirs émis. */
export async function fullyCancelled(tx: Tx, invoiceId: string, kind?: string): Promise<boolean> {
  const k = kind ?? (await tx.select({ kind: invoices.kind }).from(invoices).where(eq(invoices.id, invoiceId)))[0]?.kind;
  if (!k || k === "AVOIR") return false;
  return (await fullyCreditedIds(tx, [invoiceId])).has(invoiceId);
}

/** Dépôt encore en attente dont la facture a été annulée entre-temps : `EN_ATTENTE → ANNULE`, aucun appel. */
export async function cancelQueuedOutgoing(tx: Tx, id: string, now: Date): Promise<boolean> {
  if (!UUID.test(id)) return false;
  const r = await tx.update(einvoiceOutgoing).set({ state: "ANNULE", settledAt: now }).where(and(eq(einvoiceOutgoing.id, id), eq(einvoiceOutgoing.state, "EN_ATTENTE"))).returning({ id: einvoiceOutgoing.id });
  return r.length > 0;
}

/** Facture d'un dépôt (pour les contrôles faits avant de le réclamer). */
export async function outgoingInvoiceId(tx: Tx, id: string): Promise<string | null> {
  if (!UUID.test(id)) return null;
  const [r] = await tx.select({ invoiceId: einvoiceOutgoing.invoiceId }).from(einvoiceOutgoing).where(eq(einvoiceOutgoing.id, id));
  return r?.invoiceId ?? null;
}

export interface ClaimedOutgoing {
  id: string;
  invoiceId: string;
  requestedBy: string;
}

/**
 * Avant l'unique essai : `EN_ATTENTE → INCERTAIN`, à l'heure seulement. Une tâche rejouée ou concurrente ne gagne
 * jamais une seconde fois (null).
 */
export async function claimOutgoing(tx: Tx, id: string, now: Date): Promise<ClaimedOutgoing | null> {
  if (!UUID.test(id)) return null;
  const [r] = await tx
    .update(einvoiceOutgoing)
    .set({ state: "INCERTAIN", settledAt: now })
    .where(and(eq(einvoiceOutgoing.id, id), eq(einvoiceOutgoing.state, "EN_ATTENTE"), sql`${einvoiceOutgoing.executeAt} <= ${now.toISOString()}::timestamptz`))
    .returning({ id: einvoiceOutgoing.id, invoiceId: einvoiceOutgoing.invoiceId, requestedBy: einvoiceOutgoing.requestedBy });
  return r ?? null;
}

/** Fichier officiel, gardé dès sa fabrication, AVANT le dépôt : le document déposé n'est jamais perdu. */
export async function keepOutgoingFile(tx: Tx, id: string, file: Uint8Array): Promise<void> {
  await tx
    .insert(einvoiceOutgoingFiles)
    .values({ organizationId: ORG, outgoingId: id, content: Buffer.from(file), sha256: sha256(file) })
    .onConflictDoNothing();
}

export type OutgoingResult = { deposited: { platformId: number } } | { failed: string };

/**
 * Résultat de l'essai : déposée (journal, puis « Encaissée » mise en file pour les paiements déjà notés) ou pas
 * envoyée (raison en phrase simple). `DEJA_TRANCHE` si l'essai n'est plus ouvert.
 */
export async function settleOutgoing(tx: Tx, id: string, r: OutgoingResult, now: Date): Promise<"OK" | "DEJA_TRANCHE"> {
  if (!UUID.test(id)) return "DEJA_TRANCHE";
  const deposited = "deposited" in r;
  const [row] = await tx
    .update(einvoiceOutgoing)
    .set(deposited ? { state: "DEPOSEE", platformInvoiceId: r.deposited.platformId, settledAt: now } : { state: "PAS_ENVOYEE", failure: r.failed.slice(0, 300), settledAt: now })
    .where(and(eq(einvoiceOutgoing.id, id), inArray(einvoiceOutgoing.state, ["EN_ATTENTE", "INCERTAIN"])))
    .returning({ invoiceId: einvoiceOutgoing.invoiceId, by: einvoiceOutgoing.requestedBy });
  if (!row) return "DEJA_TRANCHE";
  // Empreinte du fichier officiel quand il a été fabriqué (ADR-016, conception § 5.3).
  const [file] = await tx.select({ sha256: einvoiceOutgoingFiles.sha256 }).from(einvoiceOutgoingFiles).where(eq(einvoiceOutgoingFiles.outgoingId, id));
  await tx.insert(auditLogs).values({ organizationId: ORG, userId: row.by, action: deposited ? "EINVOICE_SENT" : "EINVOICE_SEND_FAILED", entityType: "INVOICE", entityId: row.invoiceId, sha256: file?.sha256 ?? null });
  if (deposited) {
    const live = await livePayments(tx, row.invoiceId);
    for (const p of live) await queuePaymentReport(tx, p);
  }
  return "OK";
}

/** Dépôt incertain tranché par relecture des factures déposées : retrouvé → déposée, absent → pas envoyée. */
export async function resolveUncertain(tx: Tx, id: string, found: number | null, now: Date): Promise<"OK" | "DEJA_TRANCHE"> {
  return settleOutgoing(tx, id, found === null ? { failed: NOT_FOUND_FAILURE } : { deposited: { platformId: found } }, now);
}

/** Essais à l'heure (tâche de fond). */
export async function dueOutgoing(tx: Tx, now: Date, limit: number): Promise<string[]> {
  const rows = await tx
    .select({ id: einvoiceOutgoing.id })
    .from(einvoiceOutgoing)
    .where(and(eq(einvoiceOutgoing.state, "EN_ATTENTE"), sql`${einvoiceOutgoing.executeAt} <= ${now.toISOString()}::timestamptz`))
    .orderBy(asc(einvoiceOutgoing.executeAt))
    .limit(limit);
  return rows.map((r) => r.id);
}

/** Curseur de relecture de nos factures déposées (plus grand identifiant plateforme déjà vu). */
export async function getOutCursor(tx: Tx): Promise<number | null> {
  const [c] = await tx.select({ cursor: einvoiceConnections.outInvoiceCursor }).from(einvoiceConnections);
  return c?.cursor ?? null;
}
export async function advanceOutCursor(tx: Tx, cursor: number): Promise<void> {
  await tx.update(einvoiceConnections).set({ outInvoiceCursor: sql`greatest(coalesce(${einvoiceConnections.outInvoiceCursor}, 0), ${cursor})` });
}

/** Essais « incertains » à trancher (plus anciens d'abord). */
export async function uncertainOutgoing(tx: Tx): Promise<{ id: string; claimedAt: Date }[]> {
  const rows = await tx
    .select({ id: einvoiceOutgoing.id, claimedAt: einvoiceOutgoing.settledAt })
    .from(einvoiceOutgoing)
    .where(eq(einvoiceOutgoing.state, "INCERTAIN"))
    .orderBy(asc(einvoiceOutgoing.settledAt));
  return rows.map((r) => ({ id: r.id, claimedAt: r.claimedAt! }));
}

export interface OutgoingView {
  outgoingId: string;
  state: OutgoingState;
  platformInvoiceId: number | null;
  failure: string | null;
  /** Statuts lus, dans l'ordre où ils sont arrivés. */
  codes: string[];
  /** Dernier refus ou rejet (motif officiel et note du client), pour l'écran. */
  lastReason: { code: string; reasonCode: string | null; note: string | null } | null;
  /** Au moins un « Encaissée » parti (fr:212). */
  paymentReported: boolean;
  /** Incertain réclamé il y a moins de 2 minutes (heure de la base) : dépôt sans doute encore en cours. */
  inFlight: boolean;
}

/** Dernier essai de chaque facture et statuts lus (une facture jamais envoyée est absente). */
export async function outgoingForInvoices(tx: Tx, invoiceIds: readonly string[]): Promise<Map<string, OutgoingView>> {
  const ids = invoiceIds.filter((i) => UUID.test(i));
  const out = new Map<string, OutgoingView>();
  if (ids.length === 0) return out;
  const tries = (
    await tx
      .select({ t: einvoiceOutgoing, inFlight: sql<boolean>`coalesce(${einvoiceOutgoing.settledAt} > now() - interval '2 minutes', false)` })
      .from(einvoiceOutgoing)
      .where(inArray(einvoiceOutgoing.invoiceId, ids))
      .orderBy(desc(einvoiceOutgoing.requestedAt), desc(einvoiceOutgoing.id))
  ).map((r) => ({ ...r.t, inFlight: r.t.state === "INCERTAIN" && r.inFlight }));
  for (const t of tries) {
    // Le dépôt réussi l'emporte toujours sur un essai plus récent (il n'y en a pas, mais l'écran ne doit jamais mentir).
    const seen = out.get(t.invoiceId);
    if (seen && (seen.state === "DEPOSEE" || t.state !== "DEPOSEE")) continue;
    out.set(t.invoiceId, { outgoingId: t.id, state: t.state, platformInvoiceId: t.platformInvoiceId, failure: t.failure, codes: [], lastReason: null, paymentReported: false, inFlight: t.inFlight });
  }
  const events = await tx
    .select()
    .from(einvoiceOutgoingEvents)
    .where(inArray(einvoiceOutgoingEvents.invoiceId, ids))
    .orderBy(asc(einvoiceOutgoingEvents.occurredAt), asc(einvoiceOutgoingEvents.platformEventId));
  for (const e of events) {
    const v = out.get(e.invoiceId);
    if (!v) continue;
    v.codes.push(e.statusCode);
    if (e.reasonCode || e.note || e.statusCode === "fr:210" || e.statusCode === "fr:213" || e.statusCode === "api:rejected") v.lastReason = { code: e.statusCode, reasonCode: e.reasonCode, note: e.note };
  }
  const reported = await tx
    .selectDistinct({ invoiceId: einvoicePaymentReports.invoiceId })
    .from(einvoicePaymentReports)
    .where(and(inArray(einvoicePaymentReports.invoiceId, ids), eq(einvoicePaymentReports.state, "ENVOYEE")));
  for (const r of reported) {
    const v = out.get(r.invoiceId);
    if (v) v.paymentReported = true;
  }
  return out;
}

export interface OutgoingEventInput {
  platformEventId: number;
  platformInvoiceId: number;
  code: string;
  at: string;
  reasonCode?: string;
  note?: string;
}

/**
 * Statuts lus pour nos factures déposées : rangés sous la facture (idempotent). Un « Encaissée » lu tranche le plus
 * ancien « Encaissée » incertain de cette facture. Les statuts d'une facture qui n'est pas à nous sont ignorés.
 */
export async function ingestOutgoingEvents(tx: Tx, events: readonly OutgoingEventInput[]): Promise<{ inserted: number }> {
  const pids = [...new Set(events.map((e) => e.platformInvoiceId))];
  if (pids.length === 0) return { inserted: 0 };
  const known = await tx
    .select({ invoiceId: einvoiceOutgoing.invoiceId, pid: einvoiceOutgoing.platformInvoiceId })
    .from(einvoiceOutgoing)
    .where(and(eq(einvoiceOutgoing.state, "DEPOSEE"), inArray(einvoiceOutgoing.platformInvoiceId, pids)));
  const byPid = new Map(known.map((k) => [k.pid!, k.invoiceId]));
  const now = new Date();
  let inserted = 0;
  const touched = new Set<string>();
  for (const e of events) {
    const invoiceId = byPid.get(e.platformInvoiceId);
    if (!invoiceId || !CODE.test(e.code)) continue;
    const at = new Date(e.at);
    const note = e.note?.replace(/[\p{Cc}]/gu, " ").trim().slice(0, 500) || null;
    const [row] = await tx
      .insert(einvoiceOutgoingEvents)
      .values({
        organizationId: ORG,
        invoiceId,
        platformEventId: e.platformEventId,
        statusCode: e.code,
        reasonCode: e.reasonCode && REASON.test(e.reasonCode) ? e.reasonCode : null,
        note,
        occurredAt: Number.isNaN(at.getTime()) ? now : at,
      })
      .onConflictDoNothing()
      .returning({ id: einvoiceOutgoingEvents.id });
    if (!row) continue;
    inserted++;
    touched.add(invoiceId);
    if (e.code !== "fr:212") continue;
    // Statut d'un « Encaissée » déjà rattaché (même identifiant d'événement) : il ne tranche aucun autre paiement.
    const [mine] = await tx.select({ id: einvoicePaymentReports.id }).from(einvoicePaymentReports).where(eq(einvoicePaymentReports.platformEventId, e.platformEventId)).limit(1);
    if (mine) continue;
    const [unsure] = await tx
      .select({ id: einvoicePaymentReports.id })
      .from(einvoicePaymentReports)
      .where(and(eq(einvoicePaymentReports.invoiceId, invoiceId), eq(einvoicePaymentReports.state, "INCERTAINE")))
      .orderBy(asc(einvoicePaymentReports.createdAt))
      .limit(1);
    if (unsure) await settleReport(tx, unsure.id, { state: "ENVOYEE", eventId: e.platformEventId }, now);
  }
  // T2.5 (ADR-035) : facture rejetée ou refusée chez le client → sa relance à valider est écartée.
  for (const id of touched) await withdrawStaleReminders(tx, id);
  return { inserted };
}

// ---------------------------------------------------------------- « Encaissée »

/** Paiements vivants d'une facture : ni une annulation, ni annulés. */
async function livePayments(tx: Tx, invoiceId: string): Promise<string[]> {
  const rows = await tx
    .select({ id: invoicePayments.id })
    .from(invoicePayments)
    .where(
      and(
        eq(invoicePayments.invoiceId, invoiceId),
        isNull(invoicePayments.cancelsPaymentId),
        sql`NOT EXISTS (SELECT 1 FROM invoice_payments c WHERE c.cancels_payment_id = ${invoicePayments.id})`,
      ),
    )
    .orderBy(asc(invoicePayments.createdAt), asc(invoicePayments.id));
  return rows.map((r) => r.id);
}

/**
 * Paiement noté (à la main ou au pointage) : « Encaissée » mise en file si la facture est déposée et que la règle le
 * demande (prestations ou acompte, sans option débits). Sans effet sinon, et jamais deux fois pour un paiement.
 */
export async function queuePaymentReport(tx: Tx, paymentId: string): Promise<"MIS_EN_FILE" | "NON_DU"> {
  const [p] = await tx
    .select({ invoiceId: invoicePayments.invoiceId, amountCents: invoicePayments.amountCents, paidOn: invoicePayments.paidOn, cancels: invoicePayments.cancelsPaymentId })
    .from(invoicePayments)
    .where(eq(invoicePayments.id, paymentId));
  if (!p || p.cancels) return "NON_DU";
  const [inv] = await tx
    .select({ kind: invoices.kind, debits: sql<boolean>`coalesce(${invoices.mentionsSnapshot}->>'vatOnDebits', '') <> ''` })
    .from(invoices)
    .where(eq(invoices.id, p.invoiceId));
  if (!inv) return "NON_DU";
  const [dep] = await tx.select({ id: einvoiceOutgoing.id }).from(einvoiceOutgoing).where(and(eq(einvoiceOutgoing.invoiceId, p.invoiceId), eq(einvoiceOutgoing.state, "DEPOSEE")));
  const natures = (await tx.selectDistinct({ nature: invoiceLines.nature }).from(invoiceLines).where(eq(invoiceLines.invoiceId, p.invoiceId))).map((n) => n.nature as LineNature);
  if (!paymentReportDue({ kind: inv.kind as InvoiceKind, natures, vatOnDebits: inv.debits, deposited: Boolean(dep) })) return "NON_DU";
  const r = await tx
    .insert(einvoicePaymentReports)
    .values({ organizationId: ORG, paymentId, invoiceId: p.invoiceId, amountCents: p.amountCents, paidOn: p.paidOn, state: "EN_ATTENTE" })
    .onConflictDoNothing()
    .returning({ id: einvoicePaymentReports.id });
  return r.length ? "MIS_EN_FILE" : "NON_DU";
}

/**
 * Paiement annulé : son « Encaissée » pas encore parti est annulé. Déjà parti (ou incertain) : il reste tel quel,
 * l'annulation du paiement est déjà au journal (correction côté plateforme : étape 3c).
 */
export async function cancelPaymentReport(tx: Tx, paymentId: string, now: Date): Promise<"ANNULE" | "DEJA_ENVOYE" | "AUCUN"> {
  const [r] = await tx.select({ id: einvoicePaymentReports.id, state: einvoicePaymentReports.state }).from(einvoicePaymentReports).where(eq(einvoicePaymentReports.paymentId, paymentId)).for("update");
  if (!r) return "AUCUN";
  if (r.state !== "EN_ATTENTE") return r.state === "ANNULEE" ? "ANNULE" : "DEJA_ENVOYE";
  await tx.update(einvoicePaymentReports).set({ state: "ANNULEE", settledAt: now }).where(eq(einvoicePaymentReports.id, r.id));
  return "ANNULE";
}

/** Délai minimum entre la saisie d'un paiement et son « Encaissée » (décision de Nicolas du 14/12). */
export const PAYMENT_REPORT_DELAY_MINUTES = 10;

/**
 * « Encaissée » en attente, envoyés à la lecture suivante, mais jamais moins de 10 minutes après la saisie du paiement
 * (horloge de la base) : un paiement noté par erreur peut toujours être annulé avant l'envoi irréversible.
 */
export async function duePaymentReports(tx: Tx, limit: number): Promise<string[]> {
  const rows = await tx
    .select({ id: einvoicePaymentReports.id })
    .from(einvoicePaymentReports)
    .innerJoin(invoicePayments, eq(invoicePayments.id, einvoicePaymentReports.paymentId))
    .where(and(eq(einvoicePaymentReports.state, "EN_ATTENTE"), sql`${invoicePayments.createdAt} <= now() - make_interval(mins => ${PAYMENT_REPORT_DELAY_MINUTES})`))
    .orderBy(asc(einvoicePaymentReports.createdAt))
    .limit(limit);
  return rows.map((r) => r.id);
}

export interface ClaimedReport {
  id: string;
  paymentId: string;
  platformInvoiceId: number;
  amountCents: number;
  paidOn: string;
}

/** Avant l'unique essai : `EN_ATTENTE → INCERTAINE`. Null si déjà pris, annulé, ou facture plus déposée. */
export async function claimPaymentReport(tx: Tx, id: string, now: Date): Promise<ClaimedReport | null> {
  if (!UUID.test(id)) return null;
  const [r] = await tx
    .update(einvoicePaymentReports)
    .set({ state: "INCERTAINE", settledAt: now })
    .where(and(eq(einvoicePaymentReports.id, id), eq(einvoicePaymentReports.state, "EN_ATTENTE")))
    .returning({ id: einvoicePaymentReports.id, paymentId: einvoicePaymentReports.paymentId, invoiceId: einvoicePaymentReports.invoiceId, amountCents: einvoicePaymentReports.amountCents, paidOn: einvoicePaymentReports.paidOn });
  if (!r) return null;
  const [dep] = await tx.select({ pid: einvoiceOutgoing.platformInvoiceId }).from(einvoiceOutgoing).where(and(eq(einvoiceOutgoing.invoiceId, r.invoiceId), eq(einvoiceOutgoing.state, "DEPOSEE")));
  if (!dep?.pid) throw new Error("« Encaissée » sans dépôt : incohérence");
  return { id: r.id, paymentId: r.paymentId, platformInvoiceId: dep.pid, amountCents: r.amountCents, paidOn: r.paidOn };
}

/** `EN_ATTENTE` : l'appel n'est pas parti (plateforme saturée, accès refusé) → repris au passage suivant (migration 0019). */
export type ReportOutcome = { state: "ENVOYEE"; eventId: number | null } | { state: "REFUSEE_PAR_PLATEFORME" } | { state: "INCERTAINE" } | { state: "EN_ATTENTE" };

async function settleReport(tx: Tx, id: string, o: ReportOutcome, now: Date): Promise<void> {
  if (o.state === "INCERTAINE") return; // déjà « incertaine » depuis la réclamation
  if (o.state === "EN_ATTENTE") {
    await tx
      .update(einvoicePaymentReports)
      .set({ state: "EN_ATTENTE", settledAt: null })
      .where(and(eq(einvoicePaymentReports.id, id), eq(einvoicePaymentReports.state, "INCERTAINE")));
    return;
  }
  const [r] = await tx
    .update(einvoicePaymentReports)
    .set({ state: o.state, platformEventId: o.state === "ENVOYEE" ? o.eventId : null, settledAt: now })
    .where(and(eq(einvoicePaymentReports.id, id), eq(einvoicePaymentReports.state, "INCERTAINE")))
    .returning({ paymentId: einvoicePaymentReports.paymentId });
  if (!r || o.state !== "ENVOYEE") return;
  const [p] = await tx.select({ by: invoicePayments.createdBy }).from(invoicePayments).where(eq(invoicePayments.id, r.paymentId));
  await tx.insert(auditLogs).values({ organizationId: ORG, userId: p?.by ?? null, action: "EINVOICE_PAYMENT_REPORTED", entityType: "INVOICE_PAYMENT", entityId: r.paymentId });
}

/** Résultat de l'unique essai d'« Encaissée ». */
export async function settlePaymentReport(tx: Tx, id: string, o: ReportOutcome, now: Date): Promise<void> {
  await settleReport(tx, id, o, now);
}
