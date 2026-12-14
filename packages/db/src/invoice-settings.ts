import { and, eq, sql } from "drizzle-orm";
import { DEFAULT_INVOICE_SETTINGS, proposedVatNumber, sirenValid, type InvoiceSeries, type InvoiceSettings, type InvoiceSettingsDto } from "@timbak/shared";
import type { Tx } from "./org-context.js";
import { invoiceCounters, invoiceSettings, invoices, organizations } from "./schema/index.js";

/*
 * Réglages des factures et numéro de départ (T2.3, ADR-028). Toujours dans `withOrgContext` (RLS : dirigeant ou tâche de fond).
 */

const ORG = sql`nullif(current_setting('app.org_id', true), '')::uuid`;

export async function getInvoiceSettings(tx: Tx): Promise<InvoiceSettings> {
  const [r] = await tx.select().from(invoiceSettings);
  if (!r) return { ...DEFAULT_INVOICE_SETTINGS };
  return {
    paymentDays: r.paymentDays,
    latePenaltyText: r.latePenaltyText,
    discountText: r.discountText,
    vatNumber: r.vatNumber,
    vatNumberConfirmed: r.vatNumberConfirmedAt !== null,
    shareCapitalCents: r.shareCapitalCents,
    registration: r.registration,
    vatOnDebits: r.vatOnDebits,
    approvedCenter: r.approvedCenter,
  };
}

/** Enregistre les réglages. Un numéro de TVA confirmé garde sa date de confirmation tant qu'il ne change pas. */
export async function putInvoiceSettings(tx: Tx, s: InvoiceSettings): Promise<void> {
  const [before] = await tx.select({ vatNumber: invoiceSettings.vatNumber, at: invoiceSettings.vatNumberConfirmedAt }).from(invoiceSettings);
  const confirmedAt = !s.vatNumberConfirmed || !s.vatNumber ? null : before?.at && before.vatNumber === s.vatNumber ? before.at : sql`now()`;
  const values = {
    paymentDays: s.paymentDays,
    latePenaltyText: s.latePenaltyText,
    discountText: s.discountText,
    vatNumber: s.vatNumber,
    vatNumberConfirmedAt: confirmedAt,
    shareCapitalCents: s.shareCapitalCents,
    registration: s.registration,
    vatOnDebits: s.vatOnDebits,
    approvedCenter: s.approvedCenter,
  };
  await tx
    .insert(invoiceSettings)
    .values({ ...values, organizationId: ORG })
    .onConflictDoUpdate({ target: invoiceSettings.organizationId, set: { ...values, updatedAt: sql`now()` } });
}

/** La numérotation de cette série et de cette année a-t-elle déjà commencé (compteur existant) ? */
async function counterExists(tx: Tx, series: InvoiceSeries, year: number): Promise<boolean> {
  const [c] = await tx
    .select({ seq: invoiceCounters.lastSeq })
    .from(invoiceCounters)
    .where(and(eq(invoiceCounters.series, series), eq(invoiceCounters.year, year)));
  if (c) return true;
  const [i] = await tx
    .select({ id: invoices.id })
    .from(invoices)
    .where(and(eq(invoices.series, series), eq(invoices.year, year)))
    .limit(1);
  return Boolean(i);
}

export async function getInvoiceSettingsDto(tx: Tx, year: number): Promise<InvoiceSettingsDto> {
  const s = await getInvoiceSettings(tx);
  const [org] = await tx.select({ siret: organizations.siret }).from(organizations);
  const siren = org?.siret?.slice(0, 9) ?? null;
  return {
    ...s,
    proposedVatNumber: siren && sirenValid(siren) ? proposedVatNumber(siren) : null,
    counterStartOpen: !(await counterExists(tx, "F", year)),
    counterYear: year,
  };
}

/**
 * Numéro de départ (choix de Nicolas) : dernier numéro déjà émis cette année avec un autre outil. Réglable une seule
 * fois, avant la première facture de l'année dans Timbak ; la base refuse ensuite tout changement (`invoice_counters_guard`).
 */
export async function setCounterStart(tx: Tx, input: { series: InvoiceSeries; year: number; lastNumber: number }): Promise<"OK" | "NUMEROTATION_DEJA_COMMENCEE"> {
  if (await counterExists(tx, input.series, input.year)) return "NUMEROTATION_DEJA_COMMENCEE";
  const inserted = await tx
    .insert(invoiceCounters)
    .values({ organizationId: ORG, series: input.series, year: input.year, lastSeq: input.lastNumber, startSetAt: sql`now()` })
    .onConflictDoNothing()
    .returning({ seq: invoiceCounters.lastSeq });
  return inserted.length === 1 ? "OK" : "NUMEROTATION_DEJA_COMMENCEE";
}
