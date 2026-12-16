import { quotePdfs, signatureImages } from "./file-stores/index.js";
import { createHash } from "node:crypto";
import { and, asc, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import {
  DEFAULT_QUOTE_SETTINGS,
  VAT_CATEGORIES,
  depositCents as computeDeposit,
  displayState,
  findRate,
  formatQuoteNumber,
  legalFormLabel,
  localDate,
  quoteTotals,
  stockStatus,
  taxRateSchema,
  validUntil as computeValidUntil,
  type AcceptResultDto,
  type ClientDto,
  type ClientInput,
  type ClientSnapshot,
  type CompanySnapshot,
  type FrozenQuote,
  type QuoteDetailDto,
  type QuoteDraftInput,
  type QuoteListItemDto,
  type QuoteSettings,
  type QuoteStatus,
  type SignBlocker,
  type StockUnit,
  type Territory,
  type VatCategory,
} from "@timbak/shared";
import { recordStockMovement } from "./catalog.js";
import { depositsOfQuote, liveDeposits } from "./invoice-deposits.js";
import { liveInvoiceForQuote } from "./invoices.js";
import { folderIdForQuote, openFolderForQuote } from "./folders.js";
import type { Tx } from "./org-context.js";
import {
  auditLogs,
  catalogItems,
  clients,
  invoices,
  leaderSignatures,
  organizationTaxSettings,
  organizations,
  pendingActions,
  quoteCounters,
  quoteDocuments,
  quoteLines,
  quoteLocalDrafts,
  quoteSettings,
  quoteVatTotals,
  quotes,
  stockMovements,
  taxRates,
} from "./schema/index.js";

/*
 * Devis (T2.2, ADR-026). Toujours appelé dans `withOrgContext` : la RLS limite à l'entreprise et au dirigeant
 * (ou à une tâche de fond). Les calculs viennent de `@timbak/shared` ; la base fige un devis signé (déclencheurs).
 */

const ORG = sql`nullif(current_setting('app.org_id', true), '')::uuid`;
const USER = sql`nullif(current_setting('app.user_id', true), '')::uuid`;

// ---------------------------------------------------------------- Clients

type ClientRow = typeof clients.$inferSelect;
export const toClientDto = (r: ClientRow): ClientDto => ({
  id: r.id,
  name: r.name,
  email: r.email,
  phone: r.phone,
  addressLine1: r.addressLine1,
  addressLine2: r.addressLine2,
  postalCode: r.postalCode,
  city: r.city,
  kind: r.kind,
  siren: r.siren,
  country: r.country,
  archived: r.archivedAt !== null,
  anonymizedAt: r.anonymizedAt ? r.anonymizedAt.toISOString() : null,
});

/** 500 fiches au plus, ordre alphabétique. */
export async function listClients(tx: Tx, o: { archived: boolean }): Promise<ClientDto[]> {
  const rows = await tx
    .select()
    .from(clients)
    .where(o.archived ? isNotNull(clients.archivedAt) : isNull(clients.archivedAt))
    .orderBy(sql`lower(${clients.name})`, asc(clients.id))
    .limit(500);
  return rows.map(toClientDto);
}

export async function getClient(tx: Tx, id: string): Promise<ClientDto | null> {
  const [r] = await tx.select().from(clients).where(eq(clients.id, id));
  return r ? toClientDto(r) : null;
}

/** Fiche client à écrire : type et SIREN facultatifs (fiches d'avant T2.3, appels internes). */
export type ClientWrite = Omit<ClientInput, "kind" | "siren" | "country"> & Partial<Pick<ClientInput, "kind" | "siren" | "country">>;

export async function createClient(tx: Tx, input: ClientWrite, userId: string): Promise<ClientDto> {
  const [r] = await tx
    .insert(clients)
    .values({ ...input, organizationId: ORG, createdBy: userId })
    .returning();
  if (!r) throw new Error("createClient : fiche non créée");
  return toClientDto(r);
}

export async function updateClient(tx: Tx, id: string, input: ClientWrite): Promise<ClientDto | null> {
  const [r] = await tx
    .update(clients)
    .set({ ...input, updatedAt: sql`now()` })
    .where(eq(clients.id, id))
    .returning();
  return r ? toClientDto(r) : null;
}

export async function setClientArchived(tx: Tx, id: string, archived: boolean): Promise<ClientDto | null> {
  const [r] = await tx
    .update(clients)
    .set({ archivedAt: archived ? sql`coalesce(${clients.archivedAt}, now())` : null, updatedAt: sql`now()` })
    .where(eq(clients.id, id))
    .returning();
  return r ? toClientDto(r) : null;
}

// ---------------------------------------------------------------- Réglages

export async function getQuoteSettings(tx: Tx): Promise<QuoteSettings> {
  const [r] = await tx.select().from(quoteSettings);
  if (!r) return { ...DEFAULT_QUOTE_SETTINGS };
  return {
    validityDays: r.validityDays,
    paymentTerms: r.paymentTerms,
    depositBp: r.depositBp,
    freeQuote: r.freeQuote,
    insurerName: r.insurerName,
    insurancePolicy: r.insurancePolicy,
    insuranceArea: r.insuranceArea,
  };
}

export async function putQuoteSettings(tx: Tx, s: QuoteSettings): Promise<void> {
  await tx
    .insert(quoteSettings)
    .values({ ...s, organizationId: ORG })
    .onConflictDoUpdate({ target: quoteSettings.organizationId, set: { ...s, updatedAt: sql`now()` } });
}

// ---------------------------------------------------------------- Taux

export interface VatContext {
  /** null : taux pas encore confirmés par le dirigeant. */
  settings: { territory: Territory; chargesVat: boolean } | null;
  /** Taux en vigueur aujourd'hui, par catégorie, pour le territoire confirmé. */
  rates: Map<VatCategory, number>;
}

/** Territoire confirmé par le dirigeant (`FR_METRO` tant que rien n'est confirmé). */
export async function orgTerritory(tx: Tx): Promise<Territory> {
  const [s] = await tx
    .select({ territory: organizationTaxSettings.territory })
    .from(organizationTaxSettings)
    .orderBy(desc(organizationTaxSettings.confirmedAt))
    .limit(1);
  return s?.territory ?? "FR_METRO";
}

/** Date du jour (`AAAA-MM-JJ`) à l'heure locale du territoire confirmé (ADR-028). */
export async function orgToday(tx: Tx, now: Date): Promise<string> {
  return localDate(now, await orgTerritory(tx));
}

/** Taux de TVA en vigueur à `today` (date locale du territoire) pour le territoire confirmé : jamais devinés (règle 5). */
export async function vatContext(tx: Tx, today: string): Promise<VatContext> {
  const [s] = await tx
    .select({ territory: organizationTaxSettings.territory, chargesVat: organizationTaxSettings.chargesVat })
    .from(organizationTaxSettings)
    .orderBy(desc(organizationTaxSettings.confirmedAt))
    .limit(1);
  const territory: Territory = s?.territory ?? "FR_METRO";
  const rows = await tx
    .select({
      tax: taxRates.tax,
      territory: taxRates.territory,
      activityType: taxRates.activityType,
      period: taxRates.period,
      effectiveFrom: taxRates.effectiveFrom,
      rateBp: taxRates.rateBp,
      label: taxRates.label,
      sourceUrl: taxRates.sourceUrl,
      verifiedOn: taxRates.verifiedOn,
    })
    .from(taxRates)
    .where(and(eq(taxRates.territory, territory), eq(taxRates.tax, "TVA"), sql`${taxRates.effectiveFrom} <= ${today}`));
  const parsed = rows.map((r) => taxRateSchema.parse(r));
  const rates = new Map<VatCategory, number>();
  for (const category of VAT_CATEGORIES) {
    const r = findRate(parsed, { tax: "TVA", territory, activityType: category, period: "ALL", date: today });
    if (r && r.rateBp !== null) rates.set(category, r.rateBp);
  }
  return { settings: s ? { territory: s.territory, chargesVat: s.chargesVat === "YES" } : null, rates };
}

// ---------------------------------------------------------------- Brouillons

export type DraftError = "INTROUVABLE" | "PAS_UN_BROUILLON" | "CLIENT_INTROUVABLE" | "ARTICLE_INTROUVABLE" | "TOTAL_TROP_GRAND";

/** Un brouillon doit rester signable quel que soit le taux : son total est vérifié au pire taux (100 %). */
function totalTooBig(input: QuoteDraftInput): boolean {
  try {
    quoteTotals(input.lines.map((l) => ({ qtyMilli: l.qtyMilli, unitPriceCents: l.unitPriceCents, vatBp: 10_000 })), { chargesVat: true });
    return false;
  } catch {
    return true;
  }
}

async function checkRefs(tx: Tx, input: QuoteDraftInput): Promise<DraftError | null> {
  if (totalTooBig(input)) return "TOTAL_TROP_GRAND";
  if (input.clientId && !(await tx.select({ id: clients.id }).from(clients).where(eq(clients.id, input.clientId)))[0]) return "CLIENT_INTROUVABLE";
  const itemIds = [...new Set(input.lines.flatMap((l) => (l.catalogItemId ? [l.catalogItemId] : [])))];
  if (itemIds.length > 0) {
    const found = await tx.select({ id: catalogItems.id }).from(catalogItems).where(inArray(catalogItems.id, itemIds));
    if (found.length !== itemIds.length) return "ARTICLE_INTROUVABLE";
  }
  return null;
}

/** Le brouillon enregistré est-il exactement celui envoyé (rejeu d'un envoi dont la réponse s'est perdue) ? */
async function sameDraft(
  tx: Tx,
  id: string,
  q: { clientId: string | null; site: string | null; note: string | null; validityDays: number; depositBp: number | null },
  input: QuoteDraftInput,
): Promise<boolean> {
  if (q.clientId !== input.clientId || q.site !== input.site || q.note !== input.note || q.validityDays !== input.validityDays || q.depositBp !== input.depositBp) return false;
  const lines = await tx
    .select({ catalogItemId: quoteLines.catalogItemId, label: quoteLines.label, unit: quoteLines.unit, qtyMilli: quoteLines.qtyMilli, unitPriceCents: quoteLines.unitPriceCents, vatCategory: quoteLines.vatCategory })
    .from(quoteLines)
    .where(eq(quoteLines.quoteId, id))
    .orderBy(quoteLines.position);
  return (
    lines.length === input.lines.length &&
    lines.every((l, i) => {
      const x = input.lines[i]!;
      return l.catalogItemId === x.catalogItemId && l.label === x.label && l.unit === x.unit && l.qtyMilli === x.qtyMilli && l.unitPriceCents === x.unitPriceCents && l.vatCategory === x.vatCategory;
    })
  );
}

async function insertLines(tx: Tx, quoteId: string, input: QuoteDraftInput): Promise<void> {
  if (input.lines.length === 0) return;
  await tx.insert(quoteLines).values(
    input.lines.map((l, position) => ({
      organizationId: ORG,
      quoteId,
      position,
      catalogItemId: l.catalogItemId,
      label: l.label,
      unit: l.unit,
      qtyMilli: l.qtyMilli,
      unitPriceCents: l.unitPriceCents,
      vatCategory: l.vatCategory,
    })),
  );
}

export async function createDraft(tx: Tx, input: QuoteDraftInput, userId: string): Promise<{ id: string } | { error: DraftError }> {
  const bad = await checkRefs(tx, input);
  if (bad) return { error: bad };
  const [q] = await tx
    .insert(quotes)
    .values({ organizationId: ORG, clientId: input.clientId, site: input.site, note: input.note, validityDays: input.validityDays, depositBp: input.depositBp, createdBy: userId })
    .returning({ id: quotes.id });
  if (!q) throw new Error("createDraft : devis non créé");
  await insertLines(tx, q.id, input);
  return { id: q.id };
}

/**
 * Heure de la modification venue d'un appareil (T3.2, ADR-039). Sans `o` (écran en ligne) : maintenant.
 * `editedAt` est déjà corrigé de l'écart d'horloge par l'appareil ; il est borné à maintenant ici.
 */
/** À la milliseconde (précision des dates JavaScript), pour que la garde de version compare des valeurs identiques. */
const editedAtSql = (at?: Date) =>
  at ? sql`date_trunc('milliseconds', least(${at.toISOString()}::timestamptz, now()))` : sql`date_trunc('milliseconds', now())`;

export interface DraftClock {
  editedAt: Date;
  /** Version du serveur sur laquelle l'appareil a travaillé ; null s'il n'en a jamais reçu (création, réponse perdue). */
  baseEditedAt: Date | null;
}

/**
 * Enregistre un brouillon en entier. Le devis est verrouillé d'abord.
 * Avec `o` (T3.2) : dernier modifié gagnant (ADR-008) ET garde de version (ADR-039) — une version que
 * l'appareil n'a jamais vue n'est jamais écrasée ; il en fera une copie.
 */
export async function saveDraft(tx: Tx, id: string, input: QuoteDraftInput, o?: DraftClock): Promise<"OK" | DraftError | "VERSION_PLUS_RECENTE"> {
  const [q] = await tx
    .select({ status: quotes.status, editedAt: quotes.editedAt, clientId: quotes.clientId, site: quotes.site, note: quotes.note, validityDays: quotes.validityDays, depositBp: quotes.depositBp })
    .from(quotes)
    .where(eq(quotes.id, id))
    .for("update");
  if (!q) return "INTROUVABLE";
  if (q.status !== "BROUILLON") return "PAS_UN_BROUILLON";
  // La version de départ de l'appareil est la version actuelle : c'est une suite, l'heure (même un peu décalée) ne compte pas.
  const continues = o?.baseEditedAt != null && o.baseEditedAt.getTime() === q.editedAt.getTime();
  if (o && !continues && (o.baseEditedAt !== null || o.editedAt.getTime() <= q.editedAt.getTime())) {
    // Réponse perdue puis même envoi rejoué : rien de différent à garder, donc rien à copier.
    return (await sameDraft(tx, id, q, input)) ? "OK" : "VERSION_PLUS_RECENTE";
  }
  const bad = await checkRefs(tx, input);
  if (bad) return bad;
  await tx
    .update(quotes)
    .set({
      clientId: input.clientId,
      site: input.site,
      note: input.note,
      validityDays: input.validityDays,
      depositBp: input.depositBp,
      updatedAt: sql`now()`,
      // Une suite avance toujours la version, même si l'heure corrigée de l'appareil est un peu en arrière.
      editedAt: continues ? sql`greatest(${quotes.editedAt} + interval '1 millisecond', ${editedAtSql(o?.editedAt)})` : editedAtSql(o?.editedAt),
    })
    .where(eq(quotes.id, id));
  await tx.delete(quoteLines).where(eq(quoteLines.quoteId, id));
  await insertLines(tx, id, input);
  return "OK";
}

/**
 * Création idempotente d'un brouillon fait sur un appareil (T3.2, ADR-039). La correspondance
 * (entreprise, identifiant local) est verrouillée : deux envois simultanés donnent un seul devis.
 * Rejeu : abandonné → BROUILLON_ABANDONNE ; plus brouillon → PAS_UN_BROUILLON ; sinon la sauvegarde
 * est appliquée avec les règles de `saveDraft` (une réponse perdue ne fait perdre aucune modification).
 */
export async function createDraftOnce(
  tx: Tx,
  input: QuoteDraftInput,
  userId: string,
  o: DraftClock & { localDraftId: string },
): Promise<{ id: string; created: boolean } | { error: DraftError | "BROUILLON_ABANDONNE" | "VERSION_PLUS_RECENTE" }> {
  await tx.insert(quoteLocalDrafts).values({ organizationId: ORG, localDraftId: o.localDraftId }).onConflictDoNothing();
  const [m] = await tx
    .select({ quoteId: quoteLocalDrafts.quoteId, discardedAt: quoteLocalDrafts.discardedAt })
    .from(quoteLocalDrafts)
    .where(eq(quoteLocalDrafts.localDraftId, o.localDraftId))
    .for("update");
  if (!m) throw new Error("createDraftOnce : correspondance introuvable");
  if (m.discardedAt) return { error: "BROUILLON_ABANDONNE" };
  if (m.quoteId) {
    const r = await saveDraft(tx, m.quoteId, input, o);
    if (r === "INTROUVABLE") return { error: "BROUILLON_ABANDONNE" };
    return r === "OK" ? { id: m.quoteId, created: false } : { error: r };
  }
  const bad = await checkRefs(tx, input);
  if (bad) return { error: bad };
  const [q] = await tx
    .insert(quotes)
    .values({
      organizationId: ORG,
      clientId: input.clientId,
      site: input.site,
      note: input.note,
      validityDays: input.validityDays,
      depositBp: input.depositBp,
      createdBy: userId,
      editedAt: editedAtSql(o.editedAt),
    })
    .returning({ id: quotes.id });
  if (!q) throw new Error("createDraftOnce : devis non créé");
  await insertLines(tx, q.id, input);
  await tx.update(quoteLocalDrafts).set({ quoteId: q.id }).where(eq(quoteLocalDrafts.localDraftId, o.localDraftId));
  return { id: q.id, created: true };
}

/** Abandon d'un brouillon. Un brouillon qui corrige un devis signé ne s'abandonne pas : l'ancien reste « Remplacé ». */
export async function deleteDraft(tx: Tx, id: string): Promise<"OK" | "INTROUVABLE" | "PAS_UN_BROUILLON" | "CORRECTION"> {
  const [q] = await tx.select({ status: quotes.status }).from(quotes).where(eq(quotes.id, id)).for("update");
  if (!q) return "INTROUVABLE";
  if (q.status !== "BROUILLON") return "PAS_UN_BROUILLON";
  if ((await tx.select({ id: quotes.id }).from(quotes).where(eq(quotes.replacedByQuoteId, id)).limit(1)).length > 0) return "CORRECTION";
  // T3.2 : la correspondance d'un brouillon fait sur un appareil reste, marquée abandonnée (jamais recréé par un rejeu).
  const [m] = await tx.select({ local: quoteLocalDrafts.localDraftId }).from(quoteLocalDrafts).where(eq(quoteLocalDrafts.quoteId, id)).for("update");
  await tx.delete(quotes).where(eq(quotes.id, id));
  if (m) await tx.update(quoteLocalDrafts).set({ discardedAt: sql`now()` }).where(eq(quoteLocalDrafts.localDraftId, m.local));
  return "OK";
}

// ---------------------------------------------------------------- Lecture

type QuoteRow = typeof quotes.$inferSelect;
/** La base garantit la catégorie (contrôle `quote_lines_vat`) : elle est relue comme catégorie de TVA. */
type LineRow = Omit<typeof quoteLines.$inferSelect, "vatCategory"> & { vatCategory: VatCategory };
const asLines = (rows: (typeof quoteLines.$inferSelect)[]): LineRow[] => rows.map((r) => ({ ...r, vatCategory: r.vatCategory as VatCategory }));
const loadLines = async (tx: Tx, id: string) => asLines(await tx.select().from(quoteLines).where(eq(quoteLines.quoteId, id)).orderBy(asc(quoteLines.position)));

const iso = (d: Date | null) => (d ? d.toISOString() : null);

/** Totaux d'un brouillon (taux du jour) ou d'un devis signé (valeurs figées). */
function totalsOf(q: QuoteRow, lines: LineRow[], vat: VatContext) {
  if (q.status !== "BROUILLON") {
    return {
      chargesVat: q.chargesVat ?? true,
      vatKnown: true,
      lineViews: lines.map((l) => ({ vatBp: l.vatBp, lineTotalCents: l.lineTotalCents ?? 0 })),
      totals: null as null | ReturnType<typeof quoteTotals>,
    };
  }
  const vatKnown = vat.settings !== null && lines.every((l) => !vat.settings!.chargesVat || vat.rates.has(l.vatCategory));
  const chargesVat = vat.settings?.chargesVat ?? true;
  const priced = lines.map((l) => ({ qtyMilli: l.qtyMilli, unitPriceCents: l.unitPriceCents, vatBp: vatKnown ? (vat.rates.get(l.vatCategory) ?? 0) : 0 }));
  const totals = quoteTotals(priced, { chargesVat: vatKnown && chargesVat });
  return {
    chargesVat,
    vatKnown,
    lineViews: lines.map((l, i) => ({ vatBp: vatKnown && chargesVat ? (vat.rates.get(l.vatCategory) ?? null) : vatKnown ? 0 : null, lineTotalCents: totals.lines[i]! })),
    totals,
  };
}

async function signBlockers(tx: Tx, q: QuoteRow, lines: LineRow[], vat: VatContext): Promise<SignBlocker[]> {
  if (q.status !== "BROUILLON") return [];
  const out: SignBlocker[] = [];
  const [sig] = await tx.select({ id: leaderSignatures.id }).from(leaderSignatures).where(isNull(leaderSignatures.replacedAt));
  if (!sig) out.push("SIGNATURE_MANQUANTE");
  if (!vat.settings) out.push("TAUX_A_CONFIRMER");
  else if (vat.settings.chargesVat && lines.some((l) => !vat.rates.has(l.vatCategory))) out.push("TVA_INDISPONIBLE");
  if (!q.clientId) out.push("SANS_CLIENT");
  else {
    const [cl] = await tx.select({ a: clients.anonymizedAt }).from(clients).where(eq(clients.id, q.clientId));
    if (cl?.a) out.push("CLIENT_ANONYMISE");
  }
  if (lines.length === 0) out.push("SANS_LIGNE");
  const [org] = await tx.select({ legalName: organizations.legalName, a: organizations.addressLine1, p: organizations.postalCode, c: organizations.city }).from(organizations);
  if (!org?.legalName || !org.a || !org.p || !org.c) out.push("IDENTITE_MANQUANTE");
  return out;
}

export async function getQuote(tx: Tx, id: string, today: string): Promise<Omit<QuoteDetailDto, "serverTime"> | null> {
  const [q] = await tx.select().from(quotes).where(eq(quotes.id, id));
  if (!q) return null;
  const lines = await loadLines(tx, id);
  const vat = await vatContext(tx, today);
  const t = totalsOf(q, lines, vat);
  // Devis signé : le client tel qu'il a été figé à la signature (comme le PDF), jamais la fiche actuelle.
  const live = q.clientId ? await getClient(tx, q.clientId) : null;
  const snap = q.status === "BROUILLON" ? null : (q.clientSnapshot as ClientSnapshot | null);
  const client = snap && live ? { ...live, ...snap, id: live.id, archived: live.archived } : live;
  const byRate =
    q.status === "BROUILLON"
      ? t.totals!.byRate
      : (await tx.select().from(quoteVatTotals).where(eq(quoteVatTotals.quoteId, id)).orderBy(desc(quoteVatTotals.vatBp))).map((r) => ({ vatBp: r.vatBp, baseCents: r.baseCents, vatCents: r.vatCents }));
  const totalTtc = q.status === "BROUILLON" ? t.totals!.totalTtcCents : (q.totalTtcCents ?? 0);
  const [doc] = await tx.select({ id: quoteDocuments.id }).from(quoteDocuments).where(eq(quoteDocuments.quoteId, id));
  return {
    id: q.id,
    number: q.number,
    status: q.status,
    displayState: displayState(q.status, q.validUntil, today),
    client,
    site: q.site,
    note: q.note,
    validityDays: q.validityDays,
    depositBp: q.depositBp,
    lines: lines.map((l, i) => ({
      catalogItemId: l.catalogItemId,
      label: l.label,
      unit: l.unit,
      qtyMilli: l.qtyMilli,
      unitPriceCents: l.unitPriceCents,
      vatCategory: l.vatCategory,
      vatBp: t.lineViews[i]!.vatBp,
      lineTotalCents: t.lineViews[i]!.lineTotalCents,
    })),
    chargesVat: t.chargesVat,
    vatKnown: t.vatKnown,
    byRate,
    totalHtCents: q.status === "BROUILLON" ? t.totals!.totalHtCents : (q.totalHtCents ?? 0),
    totalVatCents: q.status === "BROUILLON" ? t.totals!.totalVatCents : (q.totalVatCents ?? 0),
    totalTtcCents: totalTtc,
    depositCents: q.status === "BROUILLON" ? (q.depositBp ? computeDeposit(totalTtc, q.depositBp) : null) : q.depositCents,
    signedAt: iso(q.signedAt),
    validUntil: q.validUntil,
    signBlockers: await signBlockers(tx, q, lines, vat),
    hasPdf: Boolean(doc),
    replacedByQuoteId: q.replacedByQuoteId,
    invoice: q.status === "ACCEPTE" ? await quoteInvoice(tx, id) : null,
    deposits: q.status === "BROUILLON" ? [] : await depositsOfQuote(tx, id, today),
    updatedAt: q.updatedAt.toISOString(),
    editedAt: q.editedAt.toISOString(),
    localDraftId: (await tx.select({ l: quoteLocalDrafts.localDraftId }).from(quoteLocalDrafts).where(eq(quoteLocalDrafts.quoteId, id)))[0]?.l ?? null,
    lastEmail: q.status === "BROUILLON" ? null : await lastQuoteEmail(tx, id),
  };
}

/** Facture en cours d'un devis accepté (T2.3) : identifiant et numéro (null tant que c'est un brouillon). */
async function quoteInvoice(tx: Tx, quoteId: string): Promise<{ id: string; number: string | null } | null> {
  const id = await liveInvoiceForQuote(tx, quoteId);
  if (!id) return null;
  const [r] = await tx.select({ number: invoices.number }).from(invoices).where(eq(invoices.id, id));
  return { id, number: r?.number ?? null };
}

/** Dernier envoi réussi du devis par email (T2.2 étape 2) : date de fin et destinataire figés dans l'action. */
export async function lastQuoteEmail(tx: Tx, quoteId: string): Promise<{ to: string; at: string } | null> {
  const [r] = await tx
    .select({ to: sql<string>`${pendingActions.payload}->>'to'`, at: pendingActions.updatedAt })
    .from(pendingActions)
    .where(and(eq(pendingActions.kind, "QUOTE_EMAIL"), eq(pendingActions.status, "DONE"), sql`${pendingActions.payload}->>'quoteId' = ${quoteId}`))
    .orderBy(desc(pendingActions.updatedAt))
    .limit(1);
  return r ? { to: r.to, at: r.at.toISOString() } : null;
}

/** 200 devis au plus, les plus récents d'abord. Le total d'un brouillon est calculé avec les taux du jour. */
export async function listQuotes(tx: Tx, today: string, o: { clientId?: string } = {}): Promise<QuoteListItemDto[]> {
  const rows = await tx
    .select({ q: quotes, clientName: clients.name })
    .from(quotes)
    .leftJoin(clients, eq(clients.id, quotes.clientId))
    .where(o.clientId ? eq(quotes.clientId, o.clientId) : undefined)
    .orderBy(desc(quotes.updatedAt), desc(quotes.id))
    .limit(200);
  const draftIds = rows.filter((r) => r.q.status === "BROUILLON").map((r) => r.q.id);
  const draftLines = draftIds.length ? asLines(await tx.select().from(quoteLines).where(inArray(quoteLines.quoteId, draftIds))) : [];
  const vat = draftIds.length ? await vatContext(tx, today) : { settings: null, rates: new Map() };
  return rows.map(({ q, clientName }) => {
    const total = q.status === "BROUILLON" ? totalsOf(q, draftLines.filter((l) => l.quoteId === q.id), vat).totals!.totalTtcCents : (q.totalTtcCents ?? 0);
    return {
      id: q.id,
      number: q.number,
      status: q.status,
      displayState: displayState(q.status, q.validUntil, today),
      // Un devis signé affiche le nom figé à la signature.
      clientName: (q.clientSnapshot as ClientSnapshot | null)?.name ?? clientName ?? null,
      totalTtcCents: total,
      updatedAt: q.updatedAt.toISOString(),
      signedAt: iso(q.signedAt),
      validUntil: q.validUntil,
    };
  });
}

// ---------------------------------------------------------------- Signature (niveau 3 : clic du dirigeant uniquement)

export type SignError = "INTROUVABLE" | "PAS_UN_BROUILLON" | "TOTAL_TROP_GRAND" | "DEVIS_CHANGE" | SignBlocker;

export interface SignDeps {
  now: Date;
  /** Fabrique le PDF à partir des données figées et de l'image de la signature (module unique `apps/api/src/pdf`). */
  buildPdf: (frozen: FrozenQuote, signaturePng: Uint8Array) => Promise<Uint8Array>;
  /**
   * Ce que le dirigeant a vu à l'aperçu : la signature est refusée (« DEVIS_CHANGE ») si le brouillon a été
   * modifié depuis, ou si le total à figer n'est plus celui affiché (taux changé entre-temps, par exemple).
   */
  seen: { updatedAt: string; totalTtcCents: number };
}

/**
 * Signe et tamponne un brouillon, en une transaction : numéro, taux, totaux, identités et PDF figés ;
 * empreinte SHA-256 des octets conservés notée au journal d'audit (ADR-016). Réservé au dirigeant connecté
 * (la RLS de `leader_signatures` ne laisse lire la signature qu'à un `ADMIN`).
 */
export async function signQuote(tx: Tx, id: string, deps: SignDeps): Promise<{ number: string; sha256: string } | { error: SignError }> {
  const [q] = await tx.select().from(quotes).where(eq(quotes.id, id)).for("update");
  if (!q) return { error: "INTROUVABLE" };
  if (q.status !== "BROUILLON") return { error: "PAS_UN_BROUILLON" };
  if (q.updatedAt.toISOString() !== deps.seen.updatedAt) return { error: "DEVIS_CHANGE" };
  const territory = await orgTerritory(tx);
  const today = localDate(deps.now, territory);
  const lines = await loadLines(tx, id);
  const vat = await vatContext(tx, today);
  const blockers = await signBlockers(tx, q, lines, vat);
  if (blockers.length > 0) return { error: blockers[0]! };

  const sig = await signatureImages.current(tx);
  const [org] = await tx.select().from(organizations);
  const client = await getClient(tx, q.clientId!);
  const settings = await getQuoteSettings(tx);
  if (!sig || !org || !client) throw new Error("signQuote : données lues incohérentes");

  const chargesVat = vat.settings!.chargesVat;
  const vatOf = (c: VatCategory) => (chargesVat ? vat.rates.get(c)! : 0);
  let totals: ReturnType<typeof quoteTotals>;
  try {
    totals = quoteTotals(
      lines.map((l) => ({ qtyMilli: l.qtyMilli, unitPriceCents: l.unitPriceCents, vatBp: vatOf(l.vatCategory) })),
      { chargesVat },
    );
  } catch {
    return { error: "TOTAL_TROP_GRAND" };
  }
  if (totals.totalTtcCents !== deps.seen.totalTtcCents) return { error: "DEVIS_CHANGE" };
  const deposit = q.depositBp ? computeDeposit(totals.totalTtcCents, q.depositBp) : null;

  const year = Number(today.slice(0, 4));
  const [counter] = await tx
    .insert(quoteCounters)
    .values({ organizationId: ORG, year, lastSeq: 1 })
    .onConflictDoUpdate({ target: [quoteCounters.organizationId, quoteCounters.year], set: { lastSeq: sql`${quoteCounters.lastSeq} + 1` } })
    .returning({ seq: quoteCounters.lastSeq });
  const seq = counter!.seq;
  const number = formatQuoteNumber(year, seq);
  const validUntil = computeValidUntil(today, q.validityDays);

  const company: CompanySnapshot = {
    legalName: org.legalName!,
    isIndividual: org.legalFormCode === "1000",
    legalFormLabel: org.legalFormCode ? legalFormLabel(org.legalFormCode) : null,
    addressLine1: org.addressLine1!,
    addressLine2: org.addressLine2,
    postalCode: org.postalCode!,
    city: org.city!,
    siret: org.siret,
    paymentTerms: settings.paymentTerms,
    freeQuote: settings.freeQuote,
    insurerName: settings.insurerName,
    insurancePolicy: settings.insurancePolicy,
    insuranceArea: settings.insuranceArea,
  };
  const clientSnap: ClientSnapshot = {
    name: client.name,
    email: client.email,
    phone: client.phone,
    addressLine1: client.addressLine1,
    addressLine2: client.addressLine2,
    postalCode: client.postalCode,
    city: client.city,
  };
  const frozen: FrozenQuote = {
    number,
    signedOn: today,
    signedAtIso: deps.now.toISOString(),
    validUntil,
    company,
    client: clientSnap,
    site: q.site,
    note: q.note,
    lines: lines.map((l, i) => ({ label: l.label, unit: l.unit, qtyMilli: l.qtyMilli, unitPriceCents: l.unitPriceCents, vatBp: vatOf(l.vatCategory), lineTotalCents: totals.lines[i]! })),
    chargesVat,
    byRate: totals.byRate,
    totalHtCents: totals.totalHtCents,
    totalVatCents: totals.totalVatCents,
    totalTtcCents: totals.totalTtcCents,
    depositBp: q.depositBp,
    depositCents: deposit,
    territory,
  };

  // Lignes et totaux d'abord (le devis est encore un brouillon), puis le PDF, le journal, et enfin le statut.
  for (const [i, l] of lines.entries()) {
    await tx.update(quoteLines).set({ vatBp: vatOf(l.vatCategory), lineTotalCents: totals.lines[i]! }).where(eq(quoteLines.id, l.id));
  }
  if (totals.byRate.length > 0) {
    await tx.insert(quoteVatTotals).values(totals.byRate.map((r) => ({ organizationId: ORG, quoteId: id, vatBp: r.vatBp, baseCents: r.baseCents, vatCents: r.vatCents })));
  }
  const pdf = Buffer.from(await deps.buildPdf(frozen, new Uint8Array(sig.png)));
  const sha256 = createHash("sha256").update(pdf).digest("hex");
  await quotePdfs.put(tx, id, pdf, sha256);
  await tx.insert(auditLogs).values({ organizationId: ORG, userId: USER, action: "QUOTE_SIGNED", entityType: "QUOTE", entityId: id, sha256 });
  await tx
    .update(quotes)
    .set({
      status: "SIGNE",
      year,
      seq,
      number,
      signedAt: deps.now,
      signedBy: USER,
      signatureId: sig.id,
      validUntil,
      chargesVat,
      totalHtCents: totals.totalHtCents,
      totalVatCents: totals.totalVatCents,
      totalTtcCents: totals.totalTtcCents,
      depositCents: deposit,
      companySnapshot: company,
      clientSnapshot: clientSnap,
      updatedAt: sql`now()`,
    })
    .where(eq(quotes.id, id));
  return { number, sha256 };
}

export async function getQuotePdf(tx: Tx, id: string): Promise<{ number: string; status: QuoteStatus; pdf: Buffer; sha256: string } | null> {
  const [r] = await tx
    .select({ number: quotes.number, status: quotes.status, sha256: quoteDocuments.sha256 })
    .from(quoteDocuments)
    .innerJoin(quotes, eq(quotes.id, quoteDocuments.quoteId))
    .where(eq(quoteDocuments.quoteId, id));
  if (!r || !r.number) return null;
  const pdf = await quotePdfs.get(tx, id);
  return pdf ? { number: r.number, status: r.status, pdf, sha256: r.sha256 } : null;
}

/**
 * Envoi réussi d'un devis par email (T2.2 étape 2, ADR-027) : qui a validé, quand, et l'empreinte du PDF parti.
 * Appelé par le worker (`SYSTEM`) dans la transaction qui termine l'action.
 */
export async function recordQuoteEmailed(tx: Tx, input: { quoteId: string; userId: string | null; sha256: string }): Promise<void> {
  await tx.insert(auditLogs).values({ organizationId: ORG, userId: input.userId, action: "QUOTE_EMAILED", entityType: "QUOTE", entityId: input.quoteId, sha256: input.sha256 });
}

// ---------------------------------------------------------------- Suites : accord, refus, annulation, correction

export type FollowUpError = "INTROUVABLE" | "STATUT_INCOMPATIBLE";

async function lockQuote(tx: Tx, id: string): Promise<{ status: QuoteStatus } | undefined> {
  const [q] = await tx.select({ status: quotes.status }).from(quotes).where(eq(quotes.id, id)).for("update");
  return q;
}

async function audit(tx: Tx, action: "QUOTE_ACCEPTED" | "QUOTE_REFUSED" | "QUOTE_CANCELLED" | "QUOTE_REPLACED", id: string) {
  await tx.insert(auditLogs).values({ organizationId: ORG, userId: USER, action, entityType: "QUOTE", entityId: id });
}

/**
 * Ordre fixe des verrous (relecture T2.1) : identifiants d'article en ordre croissant. Comparaison octet par octet
 * des UUID en minuscules = ordre de PostgreSQL pour le type `uuid`. Deux accords simultanés prennent donc les
 * verrous des articles dans le même ordre : aucun interblocage possible.
 */
export function lockOrder(ids: Iterable<string>): string[] {
  return [...new Set([...ids].map((s) => s.toLowerCase()))].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** Accord du client, enregistré par le dirigeant (choix de Nicolas) : réserve le stock des articles. Idempotent. */
/** Accord impossible à enregistrer dans le stock (quantité hors bornes) : la transaction entière est annulée. */
export class QuoteStockError extends Error {
  constructor(readonly code: string) {
    super(`acceptQuote : réservation refusée (${code})`);
  }
}

export async function acceptQuote(tx: Tx, id: string): Promise<AcceptResultDto | { error: FollowUpError }> {
  const q = await lockQuote(tx, id);
  if (!q) return { error: "INTROUVABLE" };
  if (q.status === "ACCEPTE") return { alreadyAccepted: true, reserved: [], toOrder: [], folderId: await folderIdForQuote(tx, id) };
  if (q.status !== "SIGNE") return { error: "STATUT_INCOMPATIBLE" };

  const lines = await tx
    .select({ itemId: quoteLines.catalogItemId, qty: quoteLines.qtyMilli, label: catalogItems.label, unit: catalogItems.unit, kind: catalogItems.kind })
    .from(quoteLines)
    .innerJoin(catalogItems, eq(catalogItems.id, quoteLines.catalogItemId))
    .where(and(eq(quoteLines.quoteId, id), isNotNull(quoteLines.catalogItemId)));
  const byItem = new Map<string, { qty: number; label: string; unit: StockUnit }>();
  for (const l of lines) {
    if (l.kind !== "ARTICLE" || !l.itemId) continue; // une prestation ne réserve rien
    const k = l.itemId.toLowerCase();
    const cur = byItem.get(k);
    byItem.set(k, { qty: (cur?.qty ?? 0) + l.qty, label: l.label, unit: l.unit });
  }
  const result: AcceptResultDto = { alreadyAccepted: false, reserved: [], toOrder: [], folderId: null };
  for (const itemId of lockOrder(byItem.keys())) {
    const want = byItem.get(itemId)!;
    const r = await recordStockMovement(tx, { itemId, kind: "RESERVATION", qtyMilli: want.qty, source: { kind: "DEVIS", id } });
    if ("error" in r) {
      // L'unité ou le type ont pu changer depuis la signature : la ligne n'est pas réservable, on n'invente rien.
      if (r.error === "PAS_UN_ARTICLE" || r.error === "UNITE_ENTIERE") continue;
      // Quantité cumulée hors des bornes du stock : on annule toute la transaction (aucune réservation partielle).
      throw new QuoteStockError(r.error);
    }
    result.reserved.push({ label: want.label, unit: want.unit, qtyMilli: want.qty });
    const st = stockStatus(r.level);
    if (st.state === "A_COMMANDER") result.toOrder.push({ label: want.label, unit: want.unit, missingMilli: Math.min(st.missingMilli, want.qty) });
  }
  await tx.update(quotes).set({ status: "ACCEPTE", acceptedAt: sql`now()`, updatedAt: sql`now()` }).where(eq(quotes.id, id));
  await audit(tx, "QUOTE_ACCEPTED", id);
  // Dossier administratif ouvert dans la même transaction si une liste de pièces est liée aux prestations (T3.3).
  result.folderId = (await openFolderForQuote(tx, id))?.folderId ?? null;
  return result;
}

export async function refuseQuote(tx: Tx, id: string): Promise<"OK" | FollowUpError> {
  const q = await lockQuote(tx, id);
  if (!q) return "INTROUVABLE";
  if (q.status === "REFUSE") return "OK";
  if (q.status !== "SIGNE") return "STATUT_INCOMPATIBLE";
  await tx.update(quotes).set({ status: "REFUSE", refusedAt: sql`now()`, updatedAt: sql`now()` }).where(eq(quotes.id, id));
  await audit(tx, "QUOTE_REFUSED", id);
  return "OK";
}

/** Annule un devis accepté : rend exactement ce que l'historique du stock a réservé pour ce devis, dans l'ordre fixe. */
export async function cancelQuote(tx: Tx, id: string): Promise<"OK" | FollowUpError | "FACTURE_EXISTE"> {
  const q = await lockQuote(tx, id);
  if (!q) return "INTROUVABLE";
  if (q.status === "ANNULE") return "OK";
  if (q.status !== "ACCEPTE") return "STATUT_INCOMPATIBLE";
  // Facturé (brouillon ou facture pas entièrement créditée) : l'annulation passerait par un avoir d'abord (T2.3).
  if (await liveInvoiceForQuote(tx, id)) return "FACTURE_EXISTE";
  // Un acompte émis et non annulé : le client a été facturé, l'annulation passe d'abord par un avoir (T2.3 étape 2).
  if ((await liveDeposits(tx, id)).length > 0) return "FACTURE_EXISTE";
  const net = await tx
    .select({ itemId: stockMovements.itemId, reserved: sql<string>`sum(${stockMovements.reservedDeltaMilli})::text` })
    .from(stockMovements)
    .where(and(eq(stockMovements.sourceKind, "DEVIS"), eq(stockMovements.sourceId, id)))
    .groupBy(stockMovements.itemId);
  const amounts = new Map(net.map((r) => [r.itemId.toLowerCase(), Number(r.reserved)]));
  for (const itemId of lockOrder(amounts.keys())) {
    const qty = amounts.get(itemId)!;
    if (qty <= 0) continue;
    const r = await recordStockMovement(tx, { itemId, kind: "LIBERATION", qtyMilli: qty, source: { kind: "DEVIS", id } });
    if ("error" in r) throw new Error(`cancelQuote : libération refusée (${r.error})`);
  }
  await tx.update(quotes).set({ status: "ANNULE", cancelledAt: sql`now()`, updatedAt: sql`now()` }).where(eq(quotes.id, id));
  await audit(tx, "QUOTE_CANCELLED", id);
  return "OK";
}

/** « Corriger ce devis » : copie en brouillon (mêmes client et lignes), l'ancien passe « Remplacé ». */
export async function correctQuote(tx: Tx, id: string, userId: string): Promise<{ id: string } | { error: FollowUpError }> {
  const [q] = await tx.select().from(quotes).where(eq(quotes.id, id)).for("update");
  if (!q) return { error: "INTROUVABLE" };
  if (q.status !== "SIGNE") return { error: "STATUT_INCOMPATIBLE" };
  const lines = await loadLines(tx, id);
  const [copy] = await tx
    .insert(quotes)
    .values({ organizationId: ORG, clientId: q.clientId, site: q.site, note: q.note, validityDays: q.validityDays, depositBp: q.depositBp, createdBy: userId })
    .returning({ id: quotes.id });
  if (!copy) throw new Error("correctQuote : copie non créée");
  await insertLines(tx, copy.id, {
    clientId: q.clientId,
    site: q.site,
    note: q.note,
    validityDays: q.validityDays,
    depositBp: q.depositBp,
    lines: lines.map((l) => ({ catalogItemId: l.catalogItemId, label: l.label, unit: l.unit, qtyMilli: l.qtyMilli, unitPriceCents: l.unitPriceCents, vatCategory: l.vatCategory })),
  });
  await tx.update(quotes).set({ status: "REMPLACE", replacedByQuoteId: copy.id, updatedAt: sql`now()` }).where(eq(quotes.id, id));
  await audit(tx, "QUOTE_REPLACED", id);
  return { id: copy.id };
}
