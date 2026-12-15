import {
  availableNet,
  bankPosition,
  fingerprint,
  newLines,
  proposeMatch,
  urssafDue,
  vatDue,
  type Available,
  type BankBalance,
  type BankFormat,
  type BankPeriod,
  type KnownImport,
  type LineNature,
  type MatchContext,
  type ParsedLine,
  type Proposal,
  type SkipReason,
} from "@timbak/shared";
import { queuePaymentReport } from "./einvoice-outgoing.js";
import { withdrawStaleReminders } from "./reminders.js";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { liveMatchOfPayment } from "./bank-links.js";
import { cancelPayment } from "./invoice-payments.js";
import { getInvoiceSettings } from "./invoice-settings.js";
import { invoiceFigures, lockInvoice } from "./invoices.js";
import { addReceipt, cancelReceipt, microDueAt, netCashed, vatInputs, type DuePeriod } from "./micro.js";
import type { Tx } from "./org-context.js";
import { auditLogs, bankAccounts, bankImports, bankLines, bankMatches, expenseLinks, invoicePayments, invoices, organizationTaxSettings, receivedInvoices, urssafDeclarations } from "./schema/index.js";

/*
 * Ma banque (T2.4 étape 2, ADR-031) : comptes, relevés importés ligne par ligne, pointage en 1 clic, disponible net.
 * Toute la lecture des fichiers, les doublons, les propositions et les calculs sont dans `@timbak/shared/bank` ; ici on
 * lit et on écrit seulement, en ajout seulement. Rien n'est pointé sans clic du dirigeant (niveau 3 pour les paiements).
 */

const ORG = sql`nullif(current_setting('app.org_id', true), '')::uuid`;
const USER = sql`nullif(current_setting('app.user_id', true), '')::uuid`;

/** Une ligne (import, pointage) n'est vivante que si aucune ligne d'annulation n'y renvoie. */
const importAlive = sql`NOT EXISTS (SELECT 1 FROM bank_imports w WHERE w.cancels_import_id = ${bankImports.id})`;
const matchAlive = sql`${bankMatches.cancelsMatchId} IS NULL AND NOT EXISTS (SELECT 1 FROM bank_matches c WHERE c.cancels_match_id = ${bankMatches.id})`;

// ---------------------------------------------------------------- Comptes

export interface BankAccountDto {
  id: string;
  name: string;
  last4: string | null;
  csvMapping: unknown;
  /** Dernier solde connu (relevé vivant le plus récent qui en porte un). */
  balance: BankBalance | null;
}

async function latestBalances(tx: Tx): Promise<Map<string, BankBalance>> {
  const rows = await tx
    .select({ accountId: bankImports.accountId, cents: bankImports.balanceCents, on: bankImports.balanceOn })
    .from(bankImports)
    .where(and(isNull(bankImports.cancelsImportId), sql`${bankImports.balanceOn} IS NOT NULL`, importAlive))
    .orderBy(desc(bankImports.balanceOn), desc(bankImports.createdAt));
  const out = new Map<string, BankBalance>();
  for (const r of rows) if (!out.has(r.accountId)) out.set(r.accountId, { cents: r.cents!, on: r.on! });
  return out;
}

export async function listAccounts(tx: Tx): Promise<BankAccountDto[]> {
  const accounts = await tx.select().from(bankAccounts).orderBy(asc(bankAccounts.createdAt));
  const balances = await latestBalances(tx);
  return accounts.map((a) => ({ id: a.id, name: a.name, last4: a.last4, csvMapping: a.csvMapping, balance: balances.get(a.id) ?? null }));
}

export async function createAccount(tx: Tx, input: { name: string; last4: string | null }, userId: string): Promise<{ id: string }> {
  const [a] = await tx.insert(bankAccounts).values({ organizationId: ORG, name: input.name.trim(), last4: input.last4, createdBy: userId }).returning({ id: bankAccounts.id });
  return { id: a!.id };
}

export async function renameAccount(tx: Tx, id: string, name: string): Promise<"OK" | "INTROUVABLE"> {
  const r = await tx.update(bankAccounts).set({ name: name.trim(), updatedAt: new Date() }).where(eq(bankAccounts.id, id)).returning({ id: bankAccounts.id });
  return r.length ? "OK" : "INTROUVABLE";
}

export async function saveCsvMapping(tx: Tx, id: string, mapping: object): Promise<"OK" | "INTROUVABLE"> {
  const r = await tx.update(bankAccounts).set({ csvMapping: mapping, updatedAt: new Date() }).where(eq(bankAccounts.id, id)).returning({ id: bankAccounts.id });
  return r.length ? "OK" : "INTROUVABLE";
}

// ---------------------------------------------------------------- Import

/** Relevé lu (CSV, OFX ou PDF), déjà converti par `@timbak/shared/bank`. */
export interface ParsedStatement {
  format: BankFormat;
  lines: readonly ParsedLine[];
  period: BankPeriod;
  /** Solde à une date : lu dans le fichier, saisi à l'import (CSV) ou solde de fin (PDF). */
  balance: BankBalance | null;
}

export interface ImportPreview {
  add: ParsedLine[];
  skipped: { reason: SkipReason; line: ParsedLine }[];
}

async function knownImports(tx: Tx, accountId: string): Promise<KnownImport[]> {
  const imps = await tx
    .select({ id: bankImports.id, format: bankImports.format, start: bankImports.periodStart, end: bankImports.periodEnd, withdrawn: sql<boolean>`NOT (${importAlive})` })
    .from(bankImports)
    .where(and(eq(bankImports.accountId, accountId), isNull(bankImports.cancelsImportId)));
  if (imps.length === 0) return [];
  const lines = await tx
    .select({ importId: bankLines.importId, operationOn: bankLines.operationOn, label: bankLines.label, amountCents: bankLines.amountCents, bankRef: bankLines.bankRef })
    .from(bankLines)
    .where(eq(bankLines.accountId, accountId));
  return imps.map((i) => ({
    format: i.format,
    period: { start: i.start, end: i.end },
    withdrawn: i.withdrawn,
    lines: lines.filter((l) => l.importId === i.id).map((l) => ({ operationOn: l.operationOn, label: l.label, amountCents: l.amountCents, bankRef: l.bankRef })),
  }));
}

async function accountExists(tx: Tx, accountId: string): Promise<boolean> {
  const [a] = await tx.select({ id: bankAccounts.id }).from(bankAccounts).where(eq(bankAccounts.id, accountId));
  return !!a;
}

/** Ce que l'import ajouterait et ce qu'il ignorerait, sans rien écrire. */
export async function previewImport(tx: Tx, accountId: string, parsed: ParsedStatement): Promise<ImportPreview | { error: "INTROUVABLE" }> {
  if (!(await accountExists(tx, accountId))) return { error: "INTROUVABLE" };
  return newLines(parsed.lines, parsed.format, parsed.period, await knownImports(tx, accountId));
}

export type ImportError = "INTROUVABLE" | "RIEN_A_IMPORTER";

/**
 * « Importer » : les doublons sont recalculés ici, sous verrou du compte (deux imports simultanés du même fichier
 * n'ajoutent les lignes qu'une fois). Le fichier brut n'est jamais gardé : seules les lignes retenues le sont.
 */
export async function commitImport(tx: Tx, accountId: string, parsed: ParsedStatement, userId: string): Promise<{ importId: string; added: number; skipped: number } | { error: ImportError }> {
  if (!(await accountExists(tx, accountId))) return { error: "INTROUVABLE" };
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"bank_account:" + accountId}, 0))`);
  const { add, skipped } = newLines(parsed.lines, parsed.format, parsed.period, await knownImports(tx, accountId));
  if (add.length === 0 && !parsed.balance) return { error: "RIEN_A_IMPORTER" };
  const [imp] = await tx
    .insert(bankImports)
    .values({
      organizationId: ORG,
      accountId,
      format: parsed.format,
      periodStart: parsed.period.start,
      periodEnd: parsed.period.end,
      balanceCents: parsed.balance?.cents ?? null,
      balanceOn: parsed.balance?.on ?? null,
      lineCount: add.length,
      createdBy: userId,
    })
    .returning({ id: bankImports.id });
  for (let i = 0; i < add.length; i += 500) {
    await tx.insert(bankLines).values(
      add.slice(i, i + 500).map((l) => ({
        organizationId: ORG,
        importId: imp!.id,
        accountId,
        operationOn: l.operationOn,
        label: l.label,
        amountCents: l.amountCents,
        bankRef: l.bankRef,
        fingerprint: fingerprint(l).slice(0, 400),
      })),
    );
  }
  await tx.insert(auditLogs).values({ organizationId: ORG, userId: USER, action: "BANK_IMPORTED", entityType: "BANK_IMPORT", entityId: imp!.id });
  return { importId: imp!.id, added: add.length, skipped: skipped.length };
}

export interface BankImportDto {
  id: string;
  accountId: string;
  format: BankFormat;
  periodStart: string;
  periodEnd: string;
  lineCount: number;
  balance: BankBalance | null;
  createdAt: string;
}

/** Imports vivants, du plus récent au plus ancien (pour « Retirer cet import »). */
export async function listImports(tx: Tx): Promise<BankImportDto[]> {
  const rows = await tx
    .select()
    .from(bankImports)
    .where(and(isNull(bankImports.cancelsImportId), importAlive))
    .orderBy(desc(bankImports.createdAt))
    .limit(100);
  return rows.map((r) => ({
    id: r.id,
    accountId: r.accountId,
    format: r.format,
    periodStart: r.periodStart,
    periodEnd: r.periodEnd,
    lineCount: r.lineCount,
    balance: r.balanceOn ? { cents: r.balanceCents!, on: r.balanceOn } : null,
    createdAt: r.createdAt.toISOString(),
  }));
}

/** « Retirer cet import » : une ligne de retrait s'ajoute ; refusé si l'une de ses opérations est pointée ou reliée à un frais. */
export async function withdrawImport(tx: Tx, importId: string, userId: string): Promise<"OK" | "INTROUVABLE" | "DEJA_RETIRE" | "LIGNES_POINTEES" | "LIGNES_RELIEES"> {
  const [imp] = await tx.select().from(bankImports).where(eq(bankImports.id, importId));
  if (!imp || imp.cancelsImportId) return "INTROUVABLE";
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"bank_account:" + imp.accountId}, 0))`);
  const [gone] = await tx.select({ id: bankImports.id }).from(bankImports).where(eq(bankImports.cancelsImportId, importId));
  if (gone) return "DEJA_RETIRE";
  const lineIds = (await tx.select({ id: bankLines.id }).from(bankLines).where(eq(bankLines.importId, importId))).map((l) => l.id);
  if (lineIds.length) {
    // Même verrou que le déclencheur des pointages : aucun pointage ne peut arriver pendant le retrait.
    for (const id of lineIds) await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"bank_line:" + id}, 0))`);
    const [pointed] = await tx.select({ id: bankMatches.id }).from(bankMatches).where(and(inArray(bankMatches.lineId, lineIds), matchAlive)).limit(1);
    if (pointed) return "LIGNES_POINTEES";
    // T2.6 étape 2 (ADR-037) : une opération reliée à une facture reçue ou à un frais saisi garde son import.
    // Un lien vers une facture reçue refusée est ignoré (revue I4 : comme dans le registre, ajustement 2 de Nicolas).
    const [linked] = await tx
      .select({ id: expenseLinks.id })
      .from(expenseLinks)
      .leftJoin(receivedInvoices, and(eq(receivedInvoices.organizationId, expenseLinks.organizationId), eq(receivedInvoices.id, expenseLinks.receivedInvoiceId)))
      .where(and(inArray(expenseLinks.bankLineId, lineIds), sql`${receivedInvoices.state} IS DISTINCT FROM 'REFUSEE'`))
      .limit(1);
    if (linked) return "LIGNES_RELIEES";
  }
  const [w] = await tx
    .insert(bankImports)
    .values({ organizationId: ORG, accountId: imp.accountId, format: imp.format, periodStart: imp.periodStart, periodEnd: imp.periodEnd, lineCount: 0, cancelsImportId: imp.id, createdBy: userId })
    .returning({ id: bankImports.id });
  await tx.insert(auditLogs).values({ organizationId: ORG, userId: USER, action: "BANK_IMPORT_WITHDRAWN", entityType: "BANK_IMPORT", entityId: w!.id });
  return "OK";
}

// ---------------------------------------------------------------- À pointer

export interface BankLineDto {
  id: string;
  accountId: string;
  operationOn: string;
  label: string;
  amountCents: number;
}

export interface ToMatchDto extends BankLineDto {
  proposal: Proposal | null;
}

interface CompanyFlags {
  micro: boolean;
  chargesVat: boolean;
}

async function companyFlags(tx: Tx): Promise<CompanyFlags> {
  const [s] = await tx.select().from(organizationTaxSettings).orderBy(desc(organizationTaxSettings.confirmedAt)).limit(1);
  return { micro: !!s?.isMicro, chargesVat: s?.chargesVat === "YES" };
}

/** Factures et factures d'acompte émises, pas entièrement payées (jamais les avoirs). */
async function openInvoices(tx: Tx): Promise<MatchContext["openInvoices"]> {
  const rows = await tx
    .select({ id: invoices.id, number: invoices.number, ttc: invoices.totalTtcCents, issuedOn: invoices.issuedOn, client: sql<string | null>`${invoices.clientSnapshot}->>'name'` })
    .from(invoices)
    .where(and(eq(invoices.status, "EMISE"), inArray(invoices.kind, ["FACTURE", "ACOMPTE"])));
  const figs = await invoiceFigures(
    tx,
    rows.map((r) => r.id),
  );
  return rows
    .map((r) => {
      const f = figs.get(r.id)!;
      return { id: r.id, number: r.number ?? "", clientName: r.client ?? "", restCents: (r.ttc ?? 0) - f.creditedTtcCents - f.paidCents, issuedOn: r.issuedOn ?? "" };
    })
    .filter((i) => i.restCents > 0);
}

/** Paiements notés à la main, vivants, que rien ne pointe encore. */
async function unlinkedPayments(tx: Tx): Promise<MatchContext["unlinkedPayments"]> {
  const rows = await tx
    .select({ id: invoicePayments.id, invoiceId: invoicePayments.invoiceId, paidOn: invoicePayments.paidOn, amountCents: invoicePayments.amountCents, number: invoices.number })
    .from(invoicePayments)
    .innerJoin(invoices, eq(invoices.id, invoicePayments.invoiceId))
    .where(
      and(
        isNull(invoicePayments.cancelsPaymentId),
        sql`NOT EXISTS (SELECT 1 FROM invoice_payments x WHERE x.cancels_payment_id = ${invoicePayments.id})`,
        sql`NOT EXISTS (SELECT 1 FROM bank_matches m WHERE m.payment_id = ${invoicePayments.id} AND m.cancels_match_id IS NULL AND NOT EXISTS (SELECT 1 FROM bank_matches c WHERE c.cancels_match_id = m.id))`,
      ),
    );
  return rows.map((r) => ({ id: r.id, invoiceId: r.invoiceId, invoiceNumber: r.number ?? "", paidOn: r.paidOn, amountCents: r.amountCents }));
}

/** Déclarations notées et pas encore pointées « payées ». */
async function unpaidDeclarations(tx: Tx): Promise<MatchContext["unpaidUrssaf"]> {
  const rows = await tx
    .select({ id: urssafDeclarations.id, start: urssafDeclarations.periodStart, end: urssafDeclarations.periodEnd, total: sql<string>`(${urssafDeclarations.figures}->>'totalCents')` })
    .from(urssafDeclarations)
    .where(sql`NOT EXISTS (SELECT 1 FROM bank_matches m WHERE m.declaration_id = ${urssafDeclarations.id} AND m.cancels_match_id IS NULL AND NOT EXISTS (SELECT 1 FROM bank_matches c WHERE c.cancels_match_id = m.id))`)
    .orderBy(asc(urssafDeclarations.periodStart));
  return rows.map((r) => ({ declarationId: r.id, start: r.start, end: r.end, totalCents: Number(r.total) }));
}

async function matchContext(tx: Tx): Promise<MatchContext> {
  const flags = await companyFlags(tx);
  return {
    openInvoices: await openInvoices(tx),
    unlinkedPayments: await unlinkedPayments(tx),
    unpaidUrssaf: flags.micro ? await unpaidDeclarations(tx) : [],
    micro: flags.micro,
    franchise: !flags.chargesVat,
  };
}

/** Opérations à pointer des relevés vivants (entrées, sorties URSSAF ou TVA), les plus récentes d'abord, avec leur proposition. */
export async function listToMatch(tx: Tx): Promise<ToMatchDto[]> {
  const rows = await tx
    .select({ id: bankLines.id, accountId: bankLines.accountId, operationOn: bankLines.operationOn, label: bankLines.label, amountCents: bankLines.amountCents })
    .from(bankLines)
    .where(
      and(
        sql`NOT EXISTS (SELECT 1 FROM bank_imports w WHERE w.cancels_import_id = ${bankLines.importId})`,
        sql`NOT EXISTS (SELECT 1 FROM bank_matches m WHERE m.line_id = ${bankLines.id} AND m.cancels_match_id IS NULL AND NOT EXISTS (SELECT 1 FROM bank_matches c WHERE c.cancels_match_id = m.id))`,
        // Filtré avant la limite : les sorties ordinaires, jamais pointées, ne doivent pas cacher les virements reçus.
        sql`(${bankLines.amountCents} > 0 OR upper(${bankLines.label}) ~ '(URSSAF|DGFIP|IMPOT|TVA)')`,
      ),
    )
    .orderBy(desc(bankLines.operationOn), asc(bankLines.createdAt))
    .limit(500);
  if (rows.length === 0) return [];
  const ctx = await matchContext(tx);
  const out: ToMatchDto[] = [];
  // Une proposition ne sert qu'une fois : deux virements identiques ne sont pas proposés sur le même paiement.
  const usedPayments = new Set<string>();
  const usedDeclarations = new Set<string>();
  for (const r of [...rows].sort((a, b) => (a.operationOn < b.operationOn ? -1 : a.operationOn > b.operationOn ? 1 : 0))) {
    const proposal = proposeMatch(r, {
      ...ctx,
      unlinkedPayments: ctx.unlinkedPayments.filter((p) => !usedPayments.has(p.id)),
      unpaidUrssaf: ctx.unpaidUrssaf.filter((u) => !usedDeclarations.has(u.declarationId)),
    });
    if (proposal?.kind === "PAIEMENT_RELIE") usedPayments.add(proposal.paymentId);
    if (proposal?.kind === "URSSAF" && proposal.declarationId) usedDeclarations.add(proposal.declarationId);
    // Seules deux sorties intéressent le disponible (URSSAF, TVA) : les autres ne sont pas à pointer (pas de comptabilité).
    if (r.amountCents > 0 || proposal) out.push({ ...r, proposal });
  }
  const order = new Map(rows.map((r, i) => [r.id, i]));
  return out.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
}

/** Écran « À pointer » : opérations et propositions, de quoi choisir une autre facture ou période, pointages récents. */
export async function getToMatchView(tx: Tx) {
  const lines = await listToMatch(tx);
  const ctx = await matchContext(tx);
  return {
    lines,
    openInvoices: ctx.openInvoices.map((i) => ({ id: i.id, number: i.number, clientName: i.clientName, restCents: i.restCents })),
    unpaidUrssaf: [...ctx.unpaidUrssaf],
    micro: ctx.micro,
    franchise: ctx.franchise,
    matched: await listMatched(tx),
  };
}

/** Nombre d'opérations à pointer (carte d'accueil). */
export async function countToMatch(tx: Tx): Promise<number> {
  return (await listToMatch(tx)).length;
}

// ---------------------------------------------------------------- Pointer, dépointer

export type MatchChoice =
  | { kind: "PAIEMENT_CREE"; invoiceId: string; amountCents: number }
  | { kind: "PAIEMENT_RELIE"; paymentId: string }
  | { kind: "RECETTE_SANS_FACTURE"; nature: LineNature }
  | { kind: "URSSAF"; declarationId: string }
  | { kind: "TVA"; paidUntil: string }
  | { kind: "IGNOREE" };

export type MatchError =
  | "INTROUVABLE"
  | "DEJA_POINTEE"
  | "MAUVAIS_SENS"
  | "FACTURE_INTROUVABLE"
  | "MONTANT_INVALIDE"
  | "PAIEMENT_INTROUVABLE"
  | "PAIEMENT_DEJA_POINTE"
  | "MONTANT_DIFFERENT"
  | "DECLARATION_INTROUVABLE"
  | "DECLARATION_DEJA_PAYEE"
  | "DATE_FUTURE"
  | "RECETTE_REFUSEE";

async function lockLine(tx: Tx, lineId: string) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"bank_line:" + lineId}, 0))`);
  const [l] = await tx
    .select({ id: bankLines.id, operationOn: bankLines.operationOn, label: bankLines.label, amountCents: bankLines.amountCents, importId: bankLines.importId })
    .from(bankLines)
    .where(and(eq(bankLines.id, lineId), sql`NOT EXISTS (SELECT 1 FROM bank_imports w WHERE w.cancels_import_id = ${bankLines.importId})`));
  return l;
}

async function lineMatched(tx: Tx, lineId: string): Promise<boolean> {
  const [m] = await tx.select({ id: bankMatches.id }).from(bankMatches).where(and(eq(bankMatches.lineId, lineId), matchAlive));
  return !!m;
}

async function declarationPaid(tx: Tx, declarationId: string): Promise<boolean> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"bank_declaration:" + declarationId}, 0))`);
  const [m] = await tx.select({ id: bankMatches.id }).from(bankMatches).where(and(eq(bankMatches.declarationId, declarationId), matchAlive));
  return !!m;
}

async function audit(tx: Tx, action: "BANK_MATCHED" | "BANK_UNMATCHED", matchId: string) {
  await tx.insert(auditLogs).values({ organizationId: ORG, userId: USER, action, entityType: "BANK_MATCH", entityId: matchId });
}

/**
 * Un clic du dirigeant sur une opération. « Noter le paiement » crée le paiement (date de l'opération, virement, au plus
 * le reste à payer) et le pointage dans la même transaction, facture verrouillée. « Relier » ne crée aucun paiement.
 */
export async function matchLine(tx: Tx, lineId: string, choice: MatchChoice, userId: string, today: string): Promise<{ matchId: string } | { error: MatchError }> {
  const line = await lockLine(tx, lineId);
  if (!line) return { error: "INTROUVABLE" };
  if (await lineMatched(tx, lineId)) return { error: "DEJA_POINTEE" };
  const entry = line.amountCents > 0;
  const base = { lineId, createdBy: userId };
  let values: Omit<typeof bankMatches.$inferInsert, "organizationId">;
  switch (choice.kind) {
    case "PAIEMENT_CREE": {
      if (!entry) return { error: "MAUVAIS_SENS" };
      const inv = await lockInvoice(tx, choice.invoiceId);
      if (!inv || inv.status !== "EMISE" || inv.kind === "AVOIR") return { error: "FACTURE_INTROUVABLE" };
      const f = (await invoiceFigures(tx, [inv.id])).get(inv.id)!;
      const rest = (inv.totalTtcCents ?? 0) - f.creditedTtcCents - f.paidCents;
      if (!Number.isSafeInteger(choice.amountCents) || choice.amountCents <= 0 || choice.amountCents > line.amountCents || choice.amountCents > rest) return { error: "MONTANT_INVALIDE" };
      const [p] = await tx
        .insert(invoicePayments)
        .values({ organizationId: ORG, invoiceId: inv.id, paidOn: line.operationOn, method: "VIREMENT", amountCents: choice.amountCents, note: "Pointé sur le relevé", createdBy: userId })
        .returning({ id: invoicePayments.id });
      await tx.insert(auditLogs).values({ organizationId: ORG, userId: USER, action: "INVOICE_PAYMENT_RECORDED", entityType: "INVOICE_PAYMENT", entityId: p!.id });
      await queuePaymentReport(tx, p!.id);
      await withdrawStaleReminders(tx, inv.id);
      values = { ...base, kind: "PAIEMENT_CREE", paymentId: p!.id };
      break;
    }
    case "PAIEMENT_RELIE": {
      if (!entry) return { error: "MAUVAIS_SENS" };
      const [p] = await tx.select().from(invoicePayments).where(eq(invoicePayments.id, choice.paymentId));
      if (!p || p.cancelsPaymentId) return { error: "PAIEMENT_INTROUVABLE" };
      await lockInvoice(tx, p.invoiceId);
      const [cancelled] = await tx.select({ id: invoicePayments.id }).from(invoicePayments).where(eq(invoicePayments.cancelsPaymentId, p.id));
      if (cancelled) return { error: "PAIEMENT_INTROUVABLE" };
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"bank_payment:" + p.id}, 0))`);
      if (await liveMatchOfPayment(tx, p.id)) return { error: "PAIEMENT_DEJA_POINTE" };
      if (p.amountCents !== line.amountCents) return { error: "MONTANT_DIFFERENT" };
      values = { ...base, kind: "PAIEMENT_RELIE", paymentId: p.id };
      break;
    }
    case "RECETTE_SANS_FACTURE": {
      if (!entry) return { error: "MAUVAIS_SENS" };
      const r = await addReceipt(
        tx,
        { kind: "RECETTE", receivedOn: line.operationOn, amountCents: line.amountCents, method: "VIREMENT", nature: choice.nature, clientLabel: line.label.slice(0, 120).trim() || null, invoiceId: null, reference: null },
        userId,
        today,
      );
      if ("error" in r) return { error: "RECETTE_REFUSEE" };
      values = { ...base, kind: "RECETTE_SANS_FACTURE", receiptEntryId: r.id };
      break;
    }
    case "URSSAF": {
      if (entry) return { error: "MAUVAIS_SENS" };
      const [d] = await tx.select({ id: urssafDeclarations.id }).from(urssafDeclarations).where(eq(urssafDeclarations.id, choice.declarationId));
      if (!d) return { error: "DECLARATION_INTROUVABLE" };
      if (await declarationPaid(tx, d.id)) return { error: "DECLARATION_DEJA_PAYEE" };
      values = { ...base, kind: "URSSAF", declarationId: d.id };
      break;
    }
    case "TVA": {
      if (entry) return { error: "MAUVAIS_SENS" };
      if (choice.paidUntil > today) return { error: "DATE_FUTURE" };
      values = { ...base, kind: "TVA", vatPaidUntil: choice.paidUntil };
      break;
    }
    case "IGNOREE":
      values = { ...base, kind: "IGNOREE" };
      break;
  }
  const [m] = await tx.insert(bankMatches).values({ organizationId: ORG, ...values }).returning({ id: bankMatches.id });
  await audit(tx, "BANK_MATCHED", m!.id);
  return { matchId: m!.id };
}

/** « Déjà payé » sur une période URSSAF, sans opération du relevé (paiement parti d'ailleurs ou avant le 1er relevé). */
export async function markUrssafPaid(tx: Tx, declarationId: string, userId: string): Promise<{ matchId: string } | { error: "DECLARATION_INTROUVABLE" | "DECLARATION_DEJA_PAYEE" }> {
  const [d] = await tx.select({ id: urssafDeclarations.id }).from(urssafDeclarations).where(eq(urssafDeclarations.id, declarationId));
  if (!d) return { error: "DECLARATION_INTROUVABLE" };
  if (await declarationPaid(tx, d.id)) return { error: "DECLARATION_DEJA_PAYEE" };
  const [m] = await tx.insert(bankMatches).values({ organizationId: ORG, kind: "URSSAF", declarationId: d.id, createdBy: userId }).returning({ id: bankMatches.id });
  await audit(tx, "BANK_MATCHED", m!.id);
  return { matchId: m!.id };
}

/** « TVA payée jusqu'au », sans opération du relevé. */
export async function markVatPaidUntil(tx: Tx, paidUntil: string, userId: string, today: string): Promise<{ matchId: string } | { error: "DATE_FUTURE" }> {
  if (paidUntil > today) return { error: "DATE_FUTURE" };
  const [m] = await tx.insert(bankMatches).values({ organizationId: ORG, kind: "TVA", vatPaidUntil: paidUntil, createdBy: userId }).returning({ id: bankMatches.id });
  await audit(tx, "BANK_MATCHED", m!.id);
  return { matchId: m!.id };
}

export type UnmatchError = "INTROUVABLE" | "DEJA_ANNULE" | "REMBOURSEMENT_A_ANNULER";

/**
 * « Annuler le pointage » : une ligne d'annulation s'ajoute. Un paiement créé par le pointage est annulé avec lui ;
 * un paiement noté à la main (relié) reste en place ; une recette sans facture créée par le pointage est annulée.
 */
export async function unmatch(tx: Tx, matchId: string, userId: string): Promise<"OK" | UnmatchError> {
  const [m] = await tx.select().from(bankMatches).where(eq(bankMatches.id, matchId));
  if (!m || m.cancelsMatchId) return "INTROUVABLE";
  if (m.lineId) await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"bank_line:" + m.lineId}, 0))`);
  const [gone] = await tx.select({ id: bankMatches.id }).from(bankMatches).where(eq(bankMatches.cancelsMatchId, matchId));
  if (gone) return "DEJA_ANNULE";
  let invoiceId: string | null = null;
  if (m.kind === "PAIEMENT_CREE") {
    const [p] = await tx.select().from(invoicePayments).where(eq(invoicePayments.id, m.paymentId!));
    invoiceId = p!.invoiceId;
    await lockInvoice(tx, invoiceId);
    // Règle de l'étape 1 : un client remboursé garde son remboursement ; l'annuler d'abord.
    if ((await netCashed(tx, invoiceId)) - p!.amountCents < 0) return "REMBOURSEMENT_A_ANNULER";
  }
  const [c] = await tx
    .insert(bankMatches)
    .values({
      organizationId: ORG,
      lineId: m.lineId,
      kind: m.kind,
      paymentId: m.paymentId,
      receiptEntryId: m.receiptEntryId,
      declarationId: m.declarationId,
      vatPaidUntil: m.vatPaidUntil,
      cancelsMatchId: m.id,
      createdBy: userId,
    })
    .returning({ id: bankMatches.id });
  if (m.kind === "PAIEMENT_CREE") {
    const r = await cancelPayment(tx, invoiceId!, m.paymentId!, userId);
    // Paiement déjà annulé ou reporté : le pointage tombe seul. Toute autre réponse annule tout.
    if (r !== "OK" && r !== "PAIEMENT_DEJA_ANNULE") throw new Error(`dépointage : annulation du paiement refusée (${r})`);
  }
  if (m.kind === "RECETTE_SANS_FACTURE") {
    const r = await cancelReceipt(tx, m.receiptEntryId!, userId);
    if (r !== "OK" && r !== "DEJA_ANNULEE") throw new Error(`dépointage : annulation de la recette refusée (${r})`);
  }
  await audit(tx, "BANK_UNMATCHED", c!.id);
  return "OK";
}

export interface MatchedDto extends BankLineDto {
  matchId: string;
  kind: (typeof bankMatches.$inferSelect)["kind"];
  /** Facture liée (paiement créé ou relié). */
  invoiceNumber: string | null;
}

/** Opérations pointées récemment (pour « Annuler le pointage »). */
export async function listMatched(tx: Tx): Promise<MatchedDto[]> {
  const rows = await tx
    .select({
      matchId: bankMatches.id,
      kind: bankMatches.kind,
      id: bankLines.id,
      accountId: bankLines.accountId,
      operationOn: bankLines.operationOn,
      label: bankLines.label,
      amountCents: bankLines.amountCents,
      invoiceNumber: invoices.number,
    })
    .from(bankMatches)
    .innerJoin(bankLines, eq(bankLines.id, bankMatches.lineId))
    .leftJoin(invoicePayments, eq(invoicePayments.id, bankMatches.paymentId))
    .leftJoin(invoices, eq(invoices.id, invoicePayments.invoiceId))
    .where(matchAlive)
    .orderBy(desc(bankMatches.createdAt))
    .limit(100);
  return rows;
}

// ---------------------------------------------------------------- Mon disponible

export interface UrssafDueDto {
  cents: number;
  declaredCents: number;
  estimatedCents: number;
  /** Périodes à payer (déclarées non payées, ou estimées), pour le détail et « Déjà payé ». */
  periods: (DuePeriod & { paid: boolean })[];
  rateMissing: boolean;
}

export interface AvailableDto {
  available: Available | null;
  urssaf: UrssafDueDto | null;
  /** TVA à reverser (au plus) : depuis le lendemain de `paidUntil` (null : depuis la première facture). */
  vat: { cents: number; paidUntil: string | null } | null;
  /** Paiements notés sans opération de relevé (« Déjà payé », « TVA payée jusqu'au »), annulables. */
  marks: MarkDto[];
  accounts: BankAccountDto[];
}

export interface MarkDto {
  matchId: string;
  kind: "URSSAF" | "TVA";
  paidUntil: string | null;
  start: string | null;
  end: string | null;
}

/**
 * Disponible à la date du solde (la plus ancienne si plusieurs comptes) : cotisations (micro) et TVA (entreprise qui
 * facture la TVA) sont comptées jusqu'à cette date, pas jusqu'à aujourd'hui.
 */
export async function getAvailable(tx: Tx, today: string): Promise<AvailableDto> {
  const accounts = await listAccounts(tx);
  const position = bankPosition(accounts.flatMap((a) => (a.balance ? [{ accountId: a.id, ...a.balance }] : [])));
  const asOf = position?.on ?? today;
  const flags = await companyFlags(tx);

  // Paiements notés : une opération pointée ne compte que si l'argent est parti au plus tard à la date du solde (sinon
  // il est encore dans le solde) ; « Déjà payé » sans opération compte tout de suite (paiement hors des relevés importés).
  const notes = await tx
    .select({ matchId: bankMatches.id, kind: bankMatches.kind, declarationId: bankMatches.declarationId, paidUntil: bankMatches.vatPaidUntil, lineId: bankMatches.lineId, operationOn: bankLines.operationOn })
    .from(bankMatches)
    .leftJoin(bankLines, eq(bankLines.id, bankMatches.lineId))
    .where(and(sql`${bankMatches.kind} IN ('URSSAF', 'TVA')`, matchAlive))
    .orderBy(asc(bankMatches.createdAt));
  const counted = notes.filter((n) => n.lineId === null || (n.operationOn !== null && n.operationOn <= asOf));

  let urssaf: UrssafDueDto | null = null;
  const periodsAll = flags.micro ? await microDueAt(tx, asOf) : null;
  if (periodsAll && typeof periodsAll !== "string") {
    const paidIds = new Set(counted.filter((n) => n.kind === "URSSAF").map((n) => n.declarationId));
    const withPaid = periodsAll.map((p) => ({ ...p, paid: p.declarationId !== null && paidIds.has(p.declarationId) }));
    urssaf = { ...urssafDue(withPaid), periods: withPaid.filter((p) => !p.paid), rateMissing: withPaid.some((p) => !p.paid && p.rateMissing) };
  }

  let vat: AvailableDto["vat"] = null;
  if (flags.chargesVat) {
    const paidUntil = counted.filter((n) => n.kind === "TVA" && n.paidUntil).reduce<string | null>((m, n) => (m === null || n.paidUntil! > m ? n.paidUntil! : m), null);
    const { docs, payments } = await vatInputs(tx);
    const settings = await getInvoiceSettings(tx);
    vat = { cents: vatDue(docs, payments, { vatOnDebits: settings.vatOnDebits }, paidUntil, asOf), paidUntil };
  }

  // « Déjà payé » et « TVA payée jusqu'au » notés sans opération : listés pour pouvoir les annuler.
  const lineless = notes.filter((n) => n.lineId === null);
  const declIds = lineless.flatMap((n) => (n.declarationId ? [n.declarationId] : []));
  const decls = declIds.length
    ? await tx.select({ id: urssafDeclarations.id, start: urssafDeclarations.periodStart, end: urssafDeclarations.periodEnd }).from(urssafDeclarations).where(inArray(urssafDeclarations.id, declIds))
    : [];
  const marks: MarkDto[] = lineless.map((n) => {
    const d = decls.find((x) => x.id === n.declarationId);
    return { matchId: n.matchId, kind: n.kind as "URSSAF" | "TVA", paidUntil: n.paidUntil, start: d?.start ?? null, end: d?.end ?? null };
  });

  return { available: availableNet({ bank: position, urssafCents: urssaf?.cents ?? 0, vatCents: vat?.cents ?? null, today }), urssaf, vat, marks, accounts };
}
