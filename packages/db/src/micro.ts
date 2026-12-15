import {
  buildLedger,
  declarationFigures,
  declarationPeriod,
  firstDeclarationDelayApplies,
  taxRateSchema,
  thresholdGauges,
  type DeclarationError,
  type DeclarationFigures,
  type DeclarationPeriod,
  type LedgerInvoice,
  type LedgerLine,
  type LedgerMovement,
  type LineNature,
  type MicroActivity,
  type MicroSettings,
  type PaymentMethod,
  type TaxThreshold,
  type ThresholdGauge,
  type VatDocument,
  type VatPayment,
} from "@timbak/shared";
import { and, asc, desc, eq, inArray, lt, sql } from "drizzle-orm";
import { quoteDepositBasis } from "./invoice-deposits.js";
import { lockInvoice } from "./invoices.js";
import type { Tx } from "./org-context.js";
import { invoiceLines, invoicePayments, invoices, organizationTaxSettings, receiptEntries, taxRates, taxThresholds, urssafDeclarations } from "./schema/index.js";

/*
 * Mes chiffres (T2.4 étape 1, ADR-030) : lecture du livre des recettes, recettes sans facture et remboursements,
 * déclaration URSSAF notée, jauges des seuils. Tous les calculs sont dans `@timbak/shared/micro` ; ici on lit et on
 * écrit seulement. Rien n'est déclaré ni payé par Timbak : « J'ai déclaré » note des chiffres recalculés ici.
 */

const ORG = sql`nullif(current_setting('app.org_id', true), '')::uuid`;

export type MicroError = "PAS_MICRO" | "REGLAGES_INCOMPLETS";

interface MicroContext {
  settings: MicroSettings;
  chargesVat: boolean;
  /** Taux de TVA confirmés par le dirigeant (points de base), pour une recette sans facture (3c). */
  vatRates: number[];
}

/** Réglages confirmés les plus récents ; une entreprise qui n'est pas micro n'a pas d'écrans « Mes chiffres ». */
async function microContext(tx: Tx): Promise<MicroContext | MicroError> {
  const [s] = await tx.select().from(organizationTaxSettings).orderBy(desc(organizationTaxSettings.confirmedAt)).limit(1);
  return toContext(s);
}

/**
 * Réglages en vigueur à la fin d'une période (dernière confirmation avant le lendemain de `date`), pour en recalculer
 * les chiffres : activité, impôt payé avec les cotisations, formation. Aucune confirmation micro à cette date (arrivée
 * dans Timbak après la période) : les réglages actuels.
 */
async function microContextAt(tx: Tx, date: string, current: MicroContext): Promise<MicroContext> {
  const next = new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000);
  const [s] = await tx.select().from(organizationTaxSettings).where(lt(organizationTaxSettings.confirmedAt, next)).orderBy(desc(organizationTaxSettings.confirmedAt)).limit(1);
  const at = toContext(s);
  return typeof at === "string" ? current : at;
}

function toContext(s: typeof organizationTaxSettings.$inferSelect | undefined): MicroContext | MicroError {
  if (!s || !s.isMicro || !s.microActivity || !s.cfpCategory) return "PAS_MICRO";
  return {
    settings: {
      territory: s.territory,
      microActivity: s.microActivity as MicroActivity,
      secondMicroActivity: (s.secondMicroActivity as MicroActivity | null) ?? null,
      cfpCategory: s.cfpCategory as MicroSettings["cfpCategory"],
      vlOption: s.vlOption ?? false,
      activityStart: s.activityStart,
      declarationPeriod: s.declarationPeriod,
    },
    chargesVat: s.chargesVat === "YES",
    vatRates: confirmedVatRates(s.confirmedRates),
  };
}

function confirmedVatRates(rates: unknown): number[] {
  if (!Array.isArray(rates)) return [];
  return rates.flatMap((r) => (r && typeof r === "object" && (r as { tax?: unknown }).tax === "TVA" && typeof (r as { rateBp?: unknown }).rateBp === "number" ? [(r as { rateBp: number }).rateBp] : []));
}

// ---------------------------------------------------------------- Livre

export interface LedgerRow extends LedgerLine {
  /** Numéro de la facture liée (paiement, remboursement). */
  invoiceNumber: string | null;
  /** Écriture d'annulation : l'écriture qu'elle annule. */
  cancelsId: string | null;
  /** Une recette sans facture ou un remboursement encore annulable (pas déjà annulé, pas une annulation). */
  cancellable: boolean;
}

export interface LedgerTotal {
  /** `AAAA-MM` ou `AAAA-T1`… */
  key: string;
  amountCents: number;
  baseCents: number;
}

export interface LedgerDto {
  year: number;
  rows: LedgerRow[];
  months: LedgerTotal[];
  quarters: LedgerTotal[];
  total: LedgerTotal;
}

interface LoadedLedger {
  rows: LedgerRow[];
}

/**
 * Tout le livre de l'entreprise (toutes années) : la part HT et la part vente d'un encaissement dépendent de ce qui
 * a déjà été encaissé sur la facture, même l'année d'avant. Ordre : date, puis ordre d'arrivée.
 */
async function loadLedger(tx: Tx): Promise<LoadedLedger> {
  const pays = await tx
    .select({
      id: invoicePayments.id,
      date: invoicePayments.paidOn,
      amountCents: invoicePayments.amountCents,
      method: invoicePayments.method,
      invoiceId: invoicePayments.invoiceId,
      cancelsId: invoicePayments.cancelsPaymentId,
      createdAt: invoicePayments.createdAt,
      number: invoices.number,
      client: sql<string | null>`${invoices.clientSnapshot}->>'name'`,
    })
    .from(invoicePayments)
    .innerJoin(invoices, eq(invoices.id, invoicePayments.invoiceId));
  const entries = await tx.select().from(receiptEntries);
  const cancelledEntries = new Set(entries.filter((e) => e.cancelsEntryId).map((e) => e.cancelsEntryId!));

  type Pending = { m: LedgerMovement; createdAt: Date; cancelsId: string | null; cancellable: boolean };
  const all: Pending[] = [
    ...pays.map((p) => ({
      m: {
        id: p.id,
        source: "PAIEMENT" as const,
        date: p.date,
        amountCents: p.cancelsId ? -p.amountCents : p.amountCents,
        method: p.method as PaymentMethod,
        invoiceId: p.invoiceId,
        nature: null,
        clientLabel: p.client,
        reference: p.number,
      },
      createdAt: p.createdAt,
      cancelsId: p.cancelsId,
      cancellable: false,
    })),
    ...entries.map((e) => {
      const sign = (e.kind === "RECETTE" ? 1 : -1) * (e.cancelsEntryId ? -1 : 1);
      return {
        m: {
          id: e.id,
          source: e.kind,
          date: e.receivedOn,
          amountCents: sign * e.amountCents,
          method: e.method as PaymentMethod,
          invoiceId: e.invoiceId,
          nature: e.nature as LineNature,
          clientLabel: e.clientLabel,
          reference: e.reference,
          vatBp: e.vatBp,
        },
        createdAt: e.createdAt,
        cancelsId: e.cancelsEntryId,
        cancellable: !e.cancelsEntryId && !cancelledEntries.has(e.id),
      };
    }),
  ];
  all.sort((a, b) => (a.m.date === b.m.date ? a.createdAt.getTime() - b.createdAt.getTime() : a.m.date < b.m.date ? -1 : 1));

  const invoiceIds = [...new Set(all.map((p) => p.m.invoiceId).filter((x): x is string => x !== null))];
  const invMap = await ledgerInvoices(tx, invoiceIds);

  // `buildLedger` garde l'ordre d'arrivée à date égale : on lui passe la liste déjà triée.
  const lines = buildLedger(
    all.map((p) => p.m),
    invMap,
  );
  const extra = new Map(all.map((p) => [p.m.id, p]));
  return {
    rows: lines.map((l) => {
      const p = extra.get(l.id)!;
      return { ...l, invoiceNumber: l.invoiceId ? (invMap.get(l.invoiceId)?.number ?? null) : null, cancelsId: p.cancelsId, cancellable: p.cancellable };
    }),
  };
}

/**
 * T2.6 (ADR-036) : les mouvements du livre (paiements nets des annulations, remboursements, recettes sans facture), dans
 * l'ordre, pour toute entreprise — sans le refus « pas micro » de `listLedger`, qui reste réservé aux micro.
 */
export async function ledgerMovements(tx: Tx): Promise<LedgerMovement[]> {
  return (await loadLedger(tx)).rows.map((r) => ({
    id: r.id,
    source: r.source,
    date: r.date,
    amountCents: r.amountCents,
    method: r.method,
    invoiceId: r.invoiceId,
    nature: r.nature,
    vatBp: r.vatBp ?? null,
    clientLabel: r.clientLabel,
    reference: r.reference,
  }));
}

/** Factures émises vues par le livre : totaux et poids HT par nature (acompte : lignes du devis figé). */
async function ledgerInvoices(tx: Tx, invoiceIds: readonly string[]): Promise<Map<string, LedgerInvoice & { kind: string; issuedOn: string | null; vatCents: number }>> {
  const invMap = new Map<string, LedgerInvoice & { kind: string; issuedOn: string | null; vatCents: number }>();
  if (invoiceIds.length > 0) {
    const invs = await tx
      .select({ id: invoices.id, kind: invoices.kind, quoteId: invoices.quoteId, number: invoices.number, chargesVat: invoices.chargesVat, ht: invoices.totalHtCents, vat: invoices.totalVatCents, ttc: invoices.totalTtcCents, issuedOn: invoices.issuedOn })
      .from(invoices)
      .where(inArray(invoices.id, [...invoiceIds]));
    const weights = await tx
      .select({ invoiceId: invoiceLines.invoiceId, nature: invoiceLines.nature, w: sql<string>`coalesce(sum(${invoiceLines.lineTotalCents}), 0)::text` })
      .from(invoiceLines)
      .where(inArray(invoiceLines.invoiceId, [...invoiceIds]))
      .groupBy(invoiceLines.invoiceId, invoiceLines.nature);
    for (const i of invs)
      invMap.set(i.id, {
        id: i.id,
        kind: i.kind,
        issuedOn: i.issuedOn,
        number: i.number ?? "",
        chargesVat: i.chargesVat ?? false,
        totalHtCents: i.ht ?? 0,
        vatCents: i.vat ?? 0,
        totalTtcCents: i.ttc ?? 0,
        natureWeights: { BIEN: 0, SERVICE: 0 },
      });
    for (const w of weights) {
      const inv = invMap.get(w.invoiceId);
      if (inv) inv.natureWeights[w.nature as LineNature] += Number(w.w);
    }
    // Acompte : ses lignes sont regroupées par taux (une seule nature par taux, T2.3) ; la part vente / prestation suit
    // donc les lignes du devis figé, comme le solde, pour qu'acomptes + solde se répartissent comme les travaux.
    for (const i of invs.filter((x) => x.kind === "ACOMPTE" && x.quoteId)) {
      const basis = await quoteDepositBasis(tx, i.quoteId!);
      if (!basis) continue;
      const w = { BIEN: 0, SERVICE: 0 };
      for (const l of basis.lines) w[l.nature] += l.lineTotalCents;
      invMap.get(i.id)!.natureWeights = w;
    }
  }
  return invMap;
}

const sumOf = (key: string, rows: readonly LedgerRow[]): LedgerTotal => ({
  key,
  amountCents: rows.reduce((t, r) => t + r.amountCents, 0),
  baseCents: rows.reduce((t, r) => t + r.baseCents, 0),
});

/** Le livre d'une année civile, avec les totaux par mois et par trimestre. */
export async function listLedger(tx: Tx, year: number): Promise<LedgerDto | { error: MicroError }> {
  const ctx = await microContext(tx);
  if (typeof ctx === "string") return { error: ctx };
  const y = String(year);
  const rows = (await loadLedger(tx)).rows.filter((r) => r.date.startsWith(`${y}-`));
  const months = Array.from({ length: 12 }, (_, i) => {
    const k = `${y}-${String(i + 1).padStart(2, "0")}`;
    return sumOf(k, rows.filter((r) => r.date.startsWith(k)));
  });
  const quarters = [1, 2, 3, 4].map((q) => sumOf(`${y}-T${q}`, rows.filter((r) => Math.floor((Number(r.date.slice(5, 7)) - 1) / 3) + 1 === q)));
  return { year, rows, months, quarters, total: sumOf(y, rows) };
}

// ---------------------------------------------------------------- Recettes sans facture, remboursements

export interface ReceiptInput {
  kind: "RECETTE" | "REMBOURSEMENT";
  receivedOn: string;
  amountCents: number;
  method: PaymentMethod;
  nature: LineNature;
  clientLabel: string | null;
  /** Obligatoire pour un remboursement, interdit pour une recette. */
  invoiceId: string | null;
  reference: string | null;
  /** T2.4 3c : taux d'une recette sans facture quand l'entreprise facture la TVA à cette date ; vide sinon. */
  vatBp?: number | null;
}

export type ReceiptError =
  | MicroError
  | "DATE_FUTURE"
  | "TAUX_REQUIS"
  | "TAUX_NON_CONFIRME"
  | "TAUX_INTERDIT"
  | "FACTURE_ATTENDUE"
  | "FACTURE_INTERDITE"
  | "FACTURE_INTROUVABLE"
  | "REMBOURSEMENT_TROP_GRAND";

/** Net encaissé sur une facture : paiements − annulations − remboursements (+ remboursements annulés). */
export async function netCashed(tx: Tx, invoiceId: string): Promise<number> {
  const [p] = await tx
    .select({ v: sql<string>`coalesce(sum(case when ${invoicePayments.cancelsPaymentId} is null then ${invoicePayments.amountCents} else -${invoicePayments.amountCents} end), 0)::text` })
    .from(invoicePayments)
    .where(eq(invoicePayments.invoiceId, invoiceId));
  const [r] = await tx
    .select({ v: sql<string>`coalesce(sum(case when ${receiptEntries.cancelsEntryId} is null then ${receiptEntries.amountCents} else -${receiptEntries.amountCents} end), 0)::text` })
    .from(receiptEntries)
    .where(and(eq(receiptEntries.invoiceId, invoiceId), eq(receiptEntries.kind, "REMBOURSEMENT")));
  return Number(p?.v ?? 0) - Number(r?.v ?? 0);
}

/**
 * « Ajouter une recette sans facture » ou « Rembourser un client » (clic du dirigeant). Quand l'entreprise facture la
 * TVA à la date de la recette, son taux est obligatoire et doit être un taux confirmé (3c, ADR-034 lève le refus
 * d'ADR-030) : le livre et l'URSSAF en retiennent le HT. Un remboursement suit sa facture, sans taux. Un remboursement ne dépasse
 * jamais ce qui a été encaissé sur la facture (facture verrouillée pendant le contrôle).
 */
export async function addReceipt(tx: Tx, input: ReceiptInput, userId: string, today: string): Promise<{ id: string } | { error: ReceiptError }> {
  const ctx = await microContext(tx);
  if (typeof ctx === "string") return { error: ctx };
  if (input.receivedOn > today) return { error: "DATE_FUTURE" };
  const vatBp = input.vatBp ?? null;
  if (input.kind === "RECETTE") {
    if (input.invoiceId) return { error: "FACTURE_INTERDITE" };
    const at = await microContextAt(tx, input.receivedOn, ctx);
    if (!at.chargesVat && vatBp !== null) return { error: "TAUX_INTERDIT" };
    if (at.chargesVat && vatBp === null) return { error: "TAUX_REQUIS" };
    if (at.chargesVat && !at.vatRates.includes(vatBp!)) return { error: "TAUX_NON_CONFIRME" };
  } else {
    if (vatBp !== null) return { error: "TAUX_INTERDIT" };
    if (!input.invoiceId) return { error: "FACTURE_ATTENDUE" };
    const inv = await lockInvoice(tx, input.invoiceId);
    if (!inv || inv.status !== "EMISE" || inv.kind === "AVOIR") return { error: "FACTURE_INTROUVABLE" };
    if (input.amountCents > (await netCashed(tx, input.invoiceId))) return { error: "REMBOURSEMENT_TROP_GRAND" };
  }
  const [e] = await tx
    .insert(receiptEntries)
    .values({
      organizationId: ORG,
      kind: input.kind,
      receivedOn: input.receivedOn,
      amountCents: input.amountCents,
      method: input.method,
      nature: input.nature,
      clientLabel: input.clientLabel,
      invoiceId: input.invoiceId,
      reference: input.reference,
      vatBp,
      createdBy: userId,
    })
    .returning({ id: receiptEntries.id });
  return { id: e!.id };
}

export type CancelReceiptError = MicroError | "INTROUVABLE" | "DEJA_ANNULEE";

/** « Annuler cette écriture » : une écriture d'annulation de même montant, à la même date, s'ajoute. Rien n'est effacé. */
export async function cancelReceipt(tx: Tx, id: string, userId: string): Promise<"OK" | CancelReceiptError> {
  const ctx = await microContext(tx);
  if (typeof ctx === "string") return ctx;
  const [e] = await tx.select().from(receiptEntries).where(eq(receiptEntries.id, id));
  if (!e || e.cancelsEntryId) return "INTROUVABLE";
  const [c] = await tx
    .insert(receiptEntries)
    .values({
      organizationId: ORG,
      kind: e.kind,
      receivedOn: e.receivedOn,
      amountCents: e.amountCents,
      method: e.method,
      nature: e.nature,
      clientLabel: e.clientLabel,
      invoiceId: e.invoiceId,
      reference: e.reference,
      vatBp: e.vatBp,
      cancelsEntryId: e.id,
      createdBy: userId,
    })
    .onConflictDoNothing()
    .returning({ id: receiptEntries.id });
  return c ? "OK" : "DEJA_ANNULEE";
}

// ---------------------------------------------------------------- Déclaration URSSAF

export interface DeclarationDto {
  period: DeclarationPeriod;
  /** Chiffres recalculés à partir du livre, ou le taux qui manque. */
  figures: DeclarationFigures | DeclarationError;
  /** Première année : mention du délai minimum de 90 jours. */
  firstDelay: boolean;
  /** La période est terminée : on peut la déclarer. */
  ended: boolean;
  declared: { declaredOn: string; figures: DeclarationFigures } | null;
  /** Période notée « déclarée » dont le livre a changé depuis (écriture ajoutée ou annulée à une date de la période). */
  changedSinceDeclared: boolean;
  /**
   * Périodes terminées pas encore couvertes par une déclaration notée (ambre) : celles qui ont des encaissements, et
   * toutes celles depuis l'arrivée dans Timbak en micro (une déclaration à zéro reste due).
   */
  undeclared: DeclarationPeriod[];
}

export type DeclarationReadError = MicroError | "PERIODE_INVALIDE";

async function allRates(tx: Tx, territory: MicroSettings["territory"]) {
  const rows = await tx.select().from(taxRates).where(eq(taxRates.territory, territory));
  return rows.map((r) =>
    taxRateSchema.parse({ tax: r.tax, territory: r.territory, activityType: r.activityType, period: r.period, effectiveFrom: r.effectiveFrom, rateBp: r.rateBp, label: r.label, sourceUrl: r.sourceUrl, verifiedOn: r.verifiedOn }),
  );
}

async function periodOf(tx: Tx, periodStart: string | null, today: string): Promise<{ ctx: MicroContext; period: DeclarationPeriod } | DeclarationReadError> {
  const ctx = await microContext(tx);
  if (typeof ctx === "string") return ctx;
  const rhythm = ctx.settings.declarationPeriod;
  if (!rhythm) return "REGLAGES_INCOMPLETS";
  const period = declarationPeriod(periodStart ?? today, rhythm);
  if (periodStart !== null && period.start !== periodStart) return "PERIODE_INVALIDE";
  return { ctx, period };
}

/** La période demandée (par défaut celle qui contient aujourd'hui), ses chiffres et ce qui a déjà été noté. */
export async function getDeclaration(tx: Tx, periodStart: string | null, today: string): Promise<DeclarationDto | { error: DeclarationReadError }> {
  const p = await periodOf(tx, periodStart, today);
  if (typeof p === "string") return { error: p };
  const { ctx, period } = p;
  const rows = (await loadLedger(tx)).rows;
  const atEnd = await microContextAt(tx, period.end, ctx);
  const rates = await allRates(tx, ctx.settings.territory);
  const declared = await tx.select().from(urssafDeclarations);
  // Une déclaration vaut pour sa période exacte ; elle couvre les périodes plus courtes qu'elle contient (rythme changé).
  const mine = declared.find((d) => d.periodStart === period.start && d.periodEnd === period.end);
  const covered = (per: DeclarationPeriod) => declared.some((d) => d.periodStart <= per.start && d.periodEnd >= per.end);
  const rhythm = ctx.settings.declarationPeriod!;
  const undeclared = new Map<string, DeclarationPeriod>();
  const consider = (per: DeclarationPeriod) => {
    if (per.end < today && !covered(per) && !undeclared.has(per.start)) undeclared.set(per.start, per);
  };
  for (const r of rows) consider(declarationPeriod(r.date, rhythm));
  const from = await microSince(tx, ctx.settings.activityStart);
  if (from) for (let per = declarationPeriod(from, rhythm); per.end < today; per = declarationPeriod(dayAfter(per.end), rhythm)) consider(per);
  const figures = declarationFigures(rows, atEnd.settings, rates, period);
  return {
    period,
    figures,
    firstDelay: firstDeclarationDelayApplies(ctx.settings.activityStart, period),
    ended: period.end < today,
    declared: mine ? { declaredOn: mine.declaredOn, figures: mine.figures as DeclarationFigures } : null,
    changedSinceDeclared: !!mine && !sameFigures(mine.figures as DeclarationFigures, figures),
    undeclared: [...undeclared.values()].sort((a, b) => (a.start < b.start ? -1 : 1)),
  };
}

const dayAfter = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/** Premier jour suivi par Timbak : le plus tardif entre le début d'activité et la première confirmation en micro. */
async function microSince(tx: Tx, activityStart: string | null): Promise<string | null> {
  const [first] = await tx
    .select({ at: organizationTaxSettings.confirmedAt })
    .from(organizationTaxSettings)
    .where(eq(organizationTaxSettings.isMicro, true))
    .orderBy(asc(organizationTaxSettings.confirmedAt))
    .limit(1);
  if (!first) return null;
  const joined = first.at.toISOString().slice(0, 10);
  return activityStart && activityStart > joined ? activityStart : joined;
}

/** Mêmes chiffres d'affaires (au centime) et même total : la clé d'ordre du JSON stocké n'entre pas en compte. */
function sameFigures(a: DeclarationFigures, b: DeclarationFigures | DeclarationError): boolean {
  if ("error" in b) return false;
  const ca = (f: DeclarationFigures) => f.caByActivity.map((x) => `${x.activity}:${x.exactCents}`).join("|");
  return ca(a) === ca(b) && a.totalCents === b.totalCents;
}

export type DeclarationWriteError = DeclarationReadError | "PERIODE_NON_TERMINEE" | "DEJA_DECLAREE" | "TAUX_MANQUANT";

/**
 * « J'ai déclaré » (clic du dirigeant, niveau 3 : jamais proposé par l'assistant). Les chiffres sont recalculés ici,
 * jamais repris de l'écran, puis figés. Une seule fois par période.
 */
export async function recordDeclaration(tx: Tx, periodStart: string, userId: string, today: string): Promise<{ id: string; figures: DeclarationFigures } | { error: DeclarationWriteError }> {
  const p = await periodOf(tx, periodStart, today);
  if (typeof p === "string") return { error: p };
  const { ctx, period } = p;
  if (period.end >= today) return { error: "PERIODE_NON_TERMINEE" };
  const atEnd = await microContextAt(tx, period.end, ctx);
  const figures = declarationFigures((await loadLedger(tx)).rows, atEnd.settings, await allRates(tx, ctx.settings.territory), period);
  if ("error" in figures) return { error: "TAUX_MANQUANT" };
  const [d] = await tx
    .insert(urssafDeclarations)
    .values({ organizationId: ORG, periodStart: period.start, periodEnd: period.end, declaredOn: today, figures, createdBy: userId })
    .onConflictDoNothing()
    .returning({ id: urssafDeclarations.id });
  return d ? { id: d.id, figures } : { error: "DEJA_DECLAREE" };
}

// ---------------------------------------------------------------- Seuils

export interface ThresholdsDto {
  year: number;
  chargesVat: boolean;
  gauges: ThresholdGauge[];
  /** Seuils utilisés, avec leur source. */
  thresholds: TaxThreshold[];
  /** Seuils de base ou majorés dépassés l'année d'avant (le cumul repart de zéro au 1er janvier, pas l'obligation). */
  lastYearExceeded: { family: ThresholdGauge["family"]; scope: ThresholdGauge["scope"]; level: "DEPASSE_BASE" | "DEPASSE_MAJORE" }[];
}

/** Jauges de l'année de `today` : cumul, seuils de base et majoré, date estimée. */
export async function getThresholds(tx: Tx, today: string): Promise<ThresholdsDto | { error: MicroError }> {
  const ctx = await microContext(tx);
  if (typeof ctx === "string") return { error: ctx };
  const rows = (await loadLedger(tx)).rows;
  const list: TaxThreshold[] = (await tx.select().from(taxThresholds).where(eq(taxThresholds.territory, ctx.settings.territory))).map((t) => ({
    kind: t.kind,
    territory: t.territory,
    activity: t.activity,
    effectiveFrom: t.effectiveFrom,
    amountCents: t.amountCents,
    label: t.label,
    sourceUrl: t.sourceUrl,
    verifiedOn: t.verifiedOn,
  }));
  const used = list.filter((t) => t.effectiveFrom <= today);
  const year = Number(today.slice(0, 4));
  const lastEnd = `${year - 1}-12-31`;
  const lastYearExceeded: ThresholdsDto["lastYearExceeded"] = [];
  if (ctx.settings.activityStart === null || ctx.settings.activityStart <= lastEnd) {
    const last = thresholdGauges(rows, list.filter((t) => t.effectiveFrom <= lastEnd), ctx.settings, ctx.chargesVat, lastEnd);
    for (const g of last) if (g.level === "DEPASSE_BASE" || g.level === "DEPASSE_MAJORE") lastYearExceeded.push({ family: g.family, scope: g.scope, level: g.level });
  }
  return { year, chargesVat: ctx.chargesVat, gauges: thresholdGauges(rows, used, ctx.settings, ctx.chargesVat, today), thresholds: used, lastYearExceeded };
}

// ---------------------------------------------------------------- Ma banque : ce qui reste dû à une date (T2.4 étape 2)

export interface DuePeriod {
  start: string;
  end: string;
  /** Déclaration notée (total figé) ; null : période non déclarée, total recalculé. */
  declarationId: string | null;
  declaredCents: number | null;
  estimatedCents: number;
  /** Un taux manque : estimation à zéro, l'écran le dit. */
  rateMissing: boolean;
}

/**
 * Cotisations à la date du solde (ADR-031) : déclarations notées (total figé) et périodes commencées au plus tard à
 * `asOf` sans déclaration, recalculées sur les seuls encaissements jusqu'à `asOf` (un paiement reçu après le relevé
 * n'est pas encore dans le solde). L'état « payée » se lit dans les pointages, côté banque.
 */
export async function microDueAt(tx: Tx, asOf: string): Promise<DuePeriod[] | MicroError> {
  const ctx = await microContext(tx);
  if (typeof ctx === "string") return ctx;
  const rhythm = ctx.settings.declarationPeriod;
  if (!rhythm) return "REGLAGES_INCOMPLETS";
  const rows = (await loadLedger(tx)).rows.filter((r) => r.date <= asOf);
  const rates = await allRates(tx, ctx.settings.territory);
  const declared = await tx.select().from(urssafDeclarations);
  const out: DuePeriod[] = declared.map((d) => {
    const total = (d.figures as DeclarationFigures).totalCents;
    return { start: d.periodStart, end: d.periodEnd, declarationId: d.id, declaredCents: total, estimatedCents: total, rateMissing: false };
  });
  const covered = (per: DeclarationPeriod) => declared.some((d) => d.periodStart <= per.start && d.periodEnd >= per.end);
  const todo = new Map<string, DeclarationPeriod>();
  const consider = (per: DeclarationPeriod) => {
    if (per.start <= asOf && !covered(per) && !todo.has(per.start)) todo.set(per.start, per);
  };
  for (const r of rows) consider(declarationPeriod(r.date, rhythm));
  const from = await microSince(tx, ctx.settings.activityStart);
  if (from) for (let per = declarationPeriod(from, rhythm); per.start <= asOf; per = declarationPeriod(dayAfter(per.end), rhythm)) consider(per);
  for (const per of [...todo.values()].sort((a, b) => (a.start < b.start ? -1 : 1))) {
    const atEnd = await microContextAt(tx, per.end, ctx);
    const f = declarationFigures(rows, atEnd.settings, rates, per);
    out.push({ start: per.start, end: per.end, declarationId: null, declaredCents: null, estimatedCents: "error" in f ? 0 : f.totalCents, rateMissing: "error" in f });
  }
  return out;
}

/** Factures émises (avoirs compris) et encaissements signés, pour la TVA à reverser (`vatDue`). */
export async function vatInputs(tx: Tx): Promise<{ docs: VatDocument[]; payments: VatPayment[] }> {
  const issued = await tx.select({ id: invoices.id }).from(invoices).where(eq(invoices.status, "EMISE"));
  const map = await ledgerInvoices(
    tx,
    issued.map((i) => i.id),
  );
  const docs: VatDocument[] = [...map.values()]
    .filter((i) => i.issuedOn !== null)
    .map((i) => ({ id: i.id, kind: i.kind as VatDocument["kind"], issuedOn: i.issuedOn!, totalTtcCents: i.totalTtcCents, vatCents: i.vatCents, natureWeights: i.natureWeights }));
  const payments: VatPayment[] = (await loadLedger(tx)).rows.flatMap((r) => (r.invoiceId ? [{ invoiceId: r.invoiceId, date: r.date, amountCents: r.amountCents }] : []));
  return { docs, payments };
}
