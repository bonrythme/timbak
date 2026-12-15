import { and, eq, gte, inArray, isNotNull, lte, sql } from "drizzle-orm";
import {
  computeAnalytics,
  localDate,
  monthsEnding,
  previousMonths,
  type ActivityFigures,
  type AnalyticsFacts,
  type FactDoc,
  type FactLine,
  type FactPaid,
  type FactQuote,
  type InvoiceKind,
  type LineNature,
  type AnalyticsPeriod,
  type QuoteStatus,
  type StockUnit,
  type Territory,
} from "@timbak/shared";
import { loadExpenseRowsForAnalytics } from "./expenses.js";
import { invoiceFigures } from "./invoices.js";
import { ledgerMovements } from "./micro.js";
import type { Tx } from "./org-context.js";
import { orgTerritory } from "./quotes.js";
import { catalogItems, invoiceDepositDeductions, invoiceLines, invoicePayments, invoices, organizations, organizationTaxSettings, quotes } from "./schema/index.js";

/*
 * T2.6 étape 1 (ADR-036) — lecture des faits de l'analyse d'activité, dans le contexte de l'entreprise (RLS), sans
 * fonction privilégiée. Pièces émises seulement ; les montants sont ceux figés à l'émission.
 */

/** 13 mois jusqu'à la fin de la période (12 mois + même mois l'an dernier), et au moins 3 mois avant son début. */
export function analyticsWindow(p: AnalyticsPeriod): { from: string; to: string } {
  const a = monthsEnding(p.end, 13)[0]!.start;
  const b = previousMonths(p, 3)[0]!.start;
  return { from: a < b ? a : b, to: p.end };
}

export async function loadAnalyticsFacts(tx: Tx, from: string, to: string): Promise<AnalyticsFacts> {
  const territory = await orgTerritory(tx);
  // Colonnes de la pièce qualifiées à la main : sans préfixe, `credited_invoice_id` se lirait sur `c` et `id` sur `d`
  // (Drizzle n'ajoute pas le nom de table dans une requête sans jointure) — revue T2.6, C1.
  const credited = sql<InvoiceKind | null>`(select c.kind::text from invoices c where c.id = "invoices"."credited_invoice_id")`;
  const rows = await tx
    .select({
      id: invoices.id,
      number: invoices.number,
      kind: invoices.kind,
      creditedKind: credited,
      issuedOn: invoices.issuedOn,
      ht: invoices.totalHtCents,
      vat: invoices.totalVatCents,
      ttc: invoices.totalTtcCents,
      clientId: invoices.clientId,
      clientName: sql<string | null>`${invoices.clientSnapshot}->>'name'`,
      isBalance: sql<boolean>`exists (select 1 from ${invoiceDepositDeductions} d where d.invoice_id = "invoices"."id")`,
    })
    .from(invoices)
    .where(and(eq(invoices.status, "EMISE"), gte(invoices.issuedOn, from), lte(invoices.issuedOn, to)));
  const docs: FactDoc[] = rows.map((r) => ({
    id: r.id,
    number: r.number ?? "",
    kind: r.kind as InvoiceKind,
    creditedKind: r.creditedKind,
    issuedOn: r.issuedOn!,
    totalHtCents: r.ht ?? 0,
    totalVatCents: r.vat ?? 0,
    totalTtcCents: r.ttc ?? 0,
    clientKey: r.clientId ?? r.clientName ?? "",
    clientName: r.clientName ?? "",
    isBalance: r.isBalance,
  }));

  const ids = docs.map((d) => d.id);
  const lineRows =
    ids.length === 0
      ? []
      : await tx
          .select({
            docId: invoiceLines.invoiceId,
            catalogItemId: invoiceLines.catalogItemId,
            itemLabel: catalogItems.label,
            itemUnit: catalogItems.unit,
            label: invoiceLines.label,
            nature: invoiceLines.nature,
            unit: invoiceLines.unit,
            qtyMilli: invoiceLines.qtyMilli,
            lineTotalCents: invoiceLines.lineTotalCents,
            purchasePriceHtCents: invoiceLines.purchasePriceHtCents,
            costFrozen: invoiceLines.costFrozen,
            currentPurchaseCents: catalogItems.purchasePriceCents,
          })
          .from(invoiceLines)
          .leftJoin(catalogItems, eq(catalogItems.id, invoiceLines.catalogItemId))
          .where(inArray(invoiceLines.invoiceId, ids));
  const lines: FactLine[] = lineRows.map((l) => ({
    ...l,
    itemUnit: (l.itemUnit as StockUnit | null) ?? null,
    unit: l.unit as StockUnit,
    nature: l.nature as LineNature,
    lineTotalCents: l.lineTotalCents ?? 0,
  }));

  const movements = (await ledgerMovements(tx)).filter((m) => m.date >= from && m.date <= to);

  // Devis signés : dates locales du territoire.
  const qs = await tx
    .select({ signedAt: quotes.signedAt, acceptedAt: quotes.acceptedAt, status: quotes.status })
    .from(quotes)
    .where(and(isNotNull(quotes.number), isNotNull(quotes.signedAt)));
  const quoteFacts: FactQuote[] = qs
    .map((q) => ({ signedOn: localDate(q.signedAt!, territory), status: q.status as QuoteStatus, acceptedOn: q.acceptedAt ? localDate(q.acceptedAt, territory) : null }))
    .filter((q) => q.signedOn >= from && q.signedOn <= to);

  return { docs, lines, movements, ledgerInvoices: new Map(), quotes: quoteFacts, paid: await paidFacts(tx, from, to) };
}

/** Factures et acomptes payés en entier (reste ≤ 0 après avoirs), dont un paiement tombe dans la fenêtre. */
async function paidFacts(tx: Tx, from: string, to: string): Promise<FactPaid[]> {
  const cands = await tx
    .selectDistinct({ id: invoices.id, issuedOn: invoices.issuedOn, ttc: invoices.totalTtcCents })
    .from(invoices)
    .innerJoin(invoicePayments, eq(invoicePayments.invoiceId, invoices.id))
    .where(and(eq(invoices.status, "EMISE"), inArray(invoices.kind, ["FACTURE", "ACOMPTE"]), gte(invoicePayments.paidOn, from), lte(invoicePayments.paidOn, to)));
  if (cands.length === 0) return [];
  const figs = await invoiceFigures(
    tx,
    cands.map((c) => c.id),
  );
  const out: FactPaid[] = [];
  for (const c of cands) {
    const f = figs.get(c.id)!;
    if (f.paidCents > 0 && f.lastPaidOn && (c.ttc ?? 0) - f.creditedTtcCents - f.paidCents <= 0) out.push({ issuedOn: c.issuedOn!, lastPaidOn: f.lastPaidOn });
  }
  return out;
}

export interface AnalyticsProfile {
  territory: Territory;
  isMicro: boolean;
  chargesVat: boolean;
  hasAccountant: boolean;
  legalFormCode: string | null;
  nafCode: string | null;
  companyName: string;
  siret: string | null;
}

export async function analyticsProfile(tx: Tx): Promise<AnalyticsProfile> {
  const [org] = await tx.select().from(organizations);
  const [s] = await tx.select().from(organizationTaxSettings).orderBy(sql`${organizationTaxSettings.confirmedAt} desc`).limit(1);
  return {
    territory: s?.territory ?? (await orgTerritory(tx)),
    isMicro: s?.isMicro ?? false,
    chargesVat: s?.chargesVat === "YES",
    hasAccountant: org?.hasAccountant ?? false,
    legalFormCode: org?.legalFormCode ?? null,
    nafCode: org?.nafCode ?? null,
    companyName: org?.legalName ?? org?.name ?? "",
    siret: org?.siret ?? null,
  };
}

/** Chiffres d'une période (mois ou trimestre), `today` à la date locale du territoire. */
export async function getAnalytics(tx: Tx, p: AnalyticsPeriod, today: string): Promise<{ figures: ActivityFigures; profile: AnalyticsProfile; facts: AnalyticsFacts }> {
  const w = analyticsWindow(p);
  const facts = await loadAnalyticsFacts(tx, w.from, w.to);
  const ex = await loadExpenseRowsForAnalytics(tx, w.from, w.to);
  facts.expenses = ex.rows;
  facts.expenseSources = ex.hasSources;
  return { figures: computeAnalytics(facts, p, today), profile: await analyticsProfile(tx), facts };
}
