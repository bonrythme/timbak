import {
  claimReport,
  createReport,
  knownPlatformIds,
  oldestOpenPlatformReporting,
  openReports,
  pendingReportItems,
  reportingSetup,
  savePlatformReportings,
  savePushedVatRegime,
  setReportsCursor,
  settleReport,
  withOrgContext,
  type DeclarationOutcome,
  type PendingPayment,
  type PendingTransaction,
  type ReportKind,
} from "@timbak/db";
import {
  dailyPayments,
  dailyTransactions,
  localDate,
  reportingFloor,
  vatRegimeFor,
  type B2cPaymentBody,
  type B2cTransactionBody,
} from "@timbak/shared";
import { decimalToCents, type PlatformError, type PlatformTokens, type ReportedPayment, type ReportedTransaction } from "../providers/einvoice.js";
import { freshTokens, markUnauthorized, withOrgSyncLock, type EinvoiceDeps } from "./tokens.js";

/*
 * Déclarations de la nuit (T2.4 étape 3c, ADR-034), une entreprise à la fois, sous le verrou de lecture de 3a/3b :
 * (1) régime de TVA vérifié chez la plateforme ; (2) envois incertains tranchés en relisant les derniers envois, les
 * identifiants déjà connus écartés d'abord ; (3) éléments pas encore déclarés groupés par jour : un envoi par sorte ;
 * (4) transmissions à l'administration relues. « Aujourd'hui » est la date du territoire de l'entreprise (ADR-028).
 * Aucun contenu de client ne part : des totaux par jour seulement. Aucun outil de l'assistant n'appelle ce module.
 */

type Log = (event: string, fields?: Record<string, string | number>) => void;
export type ReportsDeps = EinvoiceDeps & { log?: Log };
export type ReportsResult =
  | { sent: number; refused: number; pending: number }
  | { skipped: "NON_BRANCHE" | "RYTHME_TVA" | "TERRITOIRE" | "AVANT_DEPART" }
  | { error: PlatformError["error"] }
  /** Lecture ou dépôt en cours pour l'entreprise : la tâche est repoussée à cette heure (jamais perdue). */
  | { retryAt: Date };

const RECENT = 200;
const BUSY_RETRY_MS = 5_000;
/**
 * Totaux par envoi : bien sous les RECENT derniers relus pour trancher un envoi incertain (revue I5) ; et rien de la
 * même sorte ne part après un envoi incertain, pour qu'il reste parmi les derniers enregistrés à la relecture.
 */
const MAX_BODIES = 150;
const MAX_READ_PAGES = 10;
/** Un envoi incertain absent chez la plateforme n'est renvoyé qu'après ce délai (l'appel a pu arriver tard). */
export const UNCERTAIN_RETRY_MS = 10 * 60_000;

export async function runReports(deps: ReportsDeps, orgId: string): Promise<ReportsResult> {
  const r = await withOrgSyncLock(deps.db, orgId, () => reportsLocked(deps, orgId));
  return r === "OCCUPE" ? { retryAt: new Date(deps.now().getTime() + BUSY_RETRY_MS) } : r;
}

/** Régime de TVA chez la plateforme : envoyé s'il diffère du dernier envoyé. null : rien à faire ou fait. */
export async function ensureVatRegime(deps: EinvoiceDeps, orgId: string, t: PlatformTokens): Promise<PlatformError | "RYTHME_TVA" | null> {
  const sys = { orgId, role: "SYSTEM" as const };
  const s = await withOrgContext(deps.db, sys, (tx) => reportingSetup(tx));
  const regime = vatRegimeFor(s);
  if (!regime) return "RYTHME_TVA";
  if (s.pushedVatRegime === regime && s.pushedVatOnDebits === s.vatOnDebits) return null;
  const r = await deps.platform.setVatRegime(t, { vatRegime: regime, hasVatOnDebits: s.vatOnDebits });
  if ("error" in r) return r;
  await withOrgContext(deps.db, sys, (tx) => savePushedVatRegime(tx, regime, s.vatOnDebits));
  return null;
}

async function reportsLocked(deps: ReportsDeps, orgId: string): Promise<ReportsResult> {
  const log = deps.log ?? (() => {});
  const sys = { orgId, role: "SYSTEM" as const };
  const setup = await withOrgContext(deps.db, sys, (tx) => reportingSetup(tx));
  if (!setup.connected) return { skipped: "NON_BRANCHE" };
  if (setup.territory === "GUYANE" || setup.territory === "MAYOTTE") return { skipped: "TERRITOIRE" };
  if (!vatRegimeFor(setup)) return { skipped: "RYTHME_TVA" };
  const today = localDate(deps.now(), setup.territory);
  const floor = reportingFloor(setup.firstActiveOn);

  let t: PlatformTokens = { accessToken: "", refreshToken: "", accessExpiresAt: "" };
  const tok = async (): Promise<PlatformError | null> => {
    const r = await freshTokens(deps, orgId);
    if ("error" in r) return r;
    t = r;
    return null;
  };
  const fail = async (e: PlatformError): Promise<ReportsResult> => {
    if (e.error === "NON_AUTORISE") await markUnauthorized(deps, orgId, t);
    return { error: e.error };
  };

  const e0 = await tok();
  if (e0) return fail(e0);
  // (1) Régime de TVA : sans lui, la plateforme ne connaît pas le rythme de transmission ; rien ne part cette nuit.
  const vr = await ensureVatRegime(deps, orgId, t);
  if (vr === "RYTHME_TVA") return { skipped: "RYTHME_TVA" };
  if (vr) return fail(vr);

  // (2) Incertains tranchés avant tout nouvel envoi.
  const now = deps.now();
  const open = await withOrgContext(deps.db, sys, (tx) => openReports(tx));
  const uncertain = open.filter((o) => o.state === "INCERTAIN");
  for (const kind of ["TRANSACTIONS", "PAIEMENTS"] as const) {
    const mine = uncertain.filter((u) => u.kind === kind);
    if (mine.length === 0) continue;
    const e = await tok();
    if (e) return fail(e);
    const remote = kind === "TRANSACTIONS" ? await deps.platform.listB2cTransactions(t, RECENT) : await deps.platform.listB2cPayments(t, RECENT);
    if ("error" in remote) return fail(remote);
    const known = await withOrgContext(deps.db, sys, (tx) => knownPlatformIds(tx, kind));
    const free = (remote as (ReportedTransaction | ReportedPayment)[]).filter((x) => !known.has(x.id));
    for (const u of mine) {
      const ids = matchSent(kind, u.payload, free);
      if (ids) {
        await withOrgContext(deps.db, sys, (tx) => settleReport(tx, u.id, { state: "ENVOYE", ids }, now));
        for (const id of ids) free.splice(free.findIndex((x) => x.id === id), 1);
        log("declaration_retrouvee", { orgId, reportId: u.id });
      } else if (u.claimedAt && now.getTime() - u.claimedAt.getTime() > UNCERTAIN_RETRY_MS) {
        await withOrgContext(deps.db, sys, (tx) => settleReport(tx, u.id, { state: "EN_ATTENTE" }, now));
        log("declaration_a_renvoyer", { orgId, reportId: u.id });
      }
    }
  }

  // (3) Nouveaux éléments : un envoi par sorte (et par tranche de 150 totaux au plus).
  if (floor && floor < today) {
    const p = await withOrgContext(deps.db, sys, (tx) => pendingReportItems(tx, today));
    await withOrgContext(deps.db, sys, async (tx) => {
      for (const chunk of chunks(p.transactions, (xs) => dailyTransactions(xs.flatMap((x) => x.parts)).length)) {
        const body = dailyTransactions(chunk.flatMap((x) => x.parts));
        if (body.length > 0) await createReport(tx, "TRANSACTIONS", body, dayTotals(chunk), chunk.map(item));
      }
      for (const chunk of chunks(p.payments, (xs) => dailyPayments(xs.flatMap((x) => x.parts)).length)) {
        const body = dailyPayments(chunk.flatMap((x) => x.parts));
        if (body.length > 0) await createReport(tx, "PAIEMENTS", body, dayTotals(chunk), chunk.map(item));
      }
    });
  }

  // Envoi : réclamé (« incertain ») avant l'appel, tranché sur la réponse.
  let sent = 0;
  let refused = 0;
  const opened = await withOrgContext(deps.db, sys, (tx) => openReports(tx));
  const held = new Set<ReportKind>(opened.filter((o) => o.state === "INCERTAIN").map((o) => o.kind));
  const waiting = opened.filter((o) => o.state === "EN_ATTENTE");
  for (const w of waiting) {
    if (held.has(w.kind)) continue;
    const e = await tok();
    if (e) return fail(e);
    const claimed = await withOrgContext(deps.db, sys, (tx) => claimReport(tx, w.id, deps.now()));
    if (!claimed) continue;
    const r =
      claimed.kind === "TRANSACTIONS"
        ? await deps.platform.postB2cTransactions(t, claimed.payload as B2cTransactionBody[])
        : await deps.platform.postB2cPayments(t, claimed.payload as B2cPaymentBody[]);
    let outcome: DeclarationOutcome | null;
    if (!("error" in r)) outcome = { state: "ENVOYE", ids: r.ids };
    else if (r.error === "REFUSE") outcome = { state: "REFUSE", failure: "message" in r && typeof r.message === "string" ? r.message : "Refusé par la plateforme." };
    else if (r.error === "INCERTAIN") {
      outcome = null;
      held.add(claimed.kind);
    }
    else outcome = { state: "EN_ATTENTE" };
    const o = outcome;
    if (o) await withOrgContext(deps.db, sys, (tx) => settleReport(tx, claimed.id, o, deps.now()));
    if (outcome?.state === "ENVOYE") sent++;
    if (outcome?.state === "REFUSE") {
      refused++;
      // Réponse de la plateforme gardée en base et au journal, jamais montrée telle quelle (revue I7).
      log("declaration_refusee", { orgId, reportId: claimed.id, failure: outcome.failure.slice(0, 300) });
    }
    if ("error" in r && (r.error === "NON_AUTORISE" || r.error === "INDISPONIBLE")) {
      if (r.error === "NON_AUTORISE") return fail({ error: "NON_AUTORISE" });
      break;
    }
  }

  // (4) Transmissions faites par la plateforme : état et dates seulement. Celles dont l'état peut encore changer
  // (accusé puis refus) sont relues : la lecture repart juste avant la plus ancienne d'entre elles.
  const reopen = await withOrgContext(deps.db, sys, (tx) => oldestOpenPlatformReporting(tx));
  let cursor = reopen !== null ? Math.min(reopen - 1, setup.reportsCursor ?? reopen - 1) : setup.reportsCursor;
  let highest = setup.reportsCursor;
  for (let i = 0; i < MAX_READ_PAGES; i++) {
    const e = await tok();
    if (e) return fail(e);
    const l = await deps.platform.listEreportings(t, cursor, 100);
    if ("error" in l) return fail(l);
    const { newlyRejected } = await withOrgContext(deps.db, sys, async (tx) => {
      const saved = await savePlatformReportings(tx, l.items);
      if (l.lastId !== null && (highest === null || l.lastId > highest)) {
        highest = l.lastId;
        await setReportsCursor(tx, l.lastId);
      }
      return saved;
    });
    // Refus par l'administration : rien n'est renvoyé (déjà chez la plateforme) ; alerte au support.
    for (const id of newlyRejected) log("declaration_refusee_administration", { orgId, platformId: id });
    if (l.lastId !== null) cursor = l.lastId;
    if (!l.hasMore || l.lastId === null) break;
  }
  const pending = (await withOrgContext(deps.db, sys, (tx) => openReports(tx))).length;
  return { sent, refused, pending };
}

const item = (x: PendingTransaction | PendingPayment) => ({ source: x.source, sourceId: x.sourceId, day: x.day });

function dayTotals(xs: (PendingTransaction | PendingPayment)[]): { day: string; cents: number }[] {
  const m = new Map<string, number>();
  for (const x of xs) for (const p of x.parts) m.set(p.day, (m.get(p.day) ?? 0) + ("amountCents" in p ? p.amountCents : p.htCents + p.vatCents));
  return [...m].sort(([a], [b]) => a.localeCompare(b)).map(([day, cents]) => ({ day, cents }));
}

/** Éléments coupés par jours entiers, pour qu'un envoi ne dépasse jamais MAX_BODIES totaux. */
function* chunks<T extends { day: string }>(xs: T[], bodies: (xs: T[]) => number): Generator<T[]> {
  const days = [...new Set(xs.map((x) => x.day))].sort();
  let cur: T[] = [];
  for (const d of days) {
    const add = xs.filter((x) => x.day === d);
    if (cur.length > 0 && bodies([...cur, ...add]) > MAX_BODIES) {
      yield cur;
      cur = [];
    }
    cur.push(...add);
  }
  if (cur.length > 0) yield cur;
}

/** Clé comparable d'un total (date et montants en centimes, taux triés). */
function txKey(date: string, category: string, ht: number, vat: number, subs: { vatBp: number; htCents: number; vatCents: number }[]): string {
  return [date, category, ht, vat, ...[...subs].sort((a, b) => b.vatBp - a.vatBp).map((s) => `${s.vatBp}:${s.htCents}:${s.vatCents}`)].join("|");
}
function payKey(date: string, subs: { vatBp: number; amountCents: number }[]): string {
  return [date, ...[...subs].sort((a, b) => b.vatBp - a.vatBp).map((s) => `${s.vatBp}:${s.amountCents}`)].join("|");
}
const c = (v: string) => decimalToCents(v) ?? Number.NaN;

/**
 * Un envoi incertain est « envoyé » si chacun de ses totaux est retrouvé parmi les derniers enregistrés chez la
 * plateforme qui ne sont à aucun autre de nos envois. Rend les identifiants retrouvés, ou null.
 */
export function matchSent(kind: ReportKind, payload: unknown[], free: (ReportedTransaction | ReportedPayment)[]): number[] | null {
  const pool = free.map((r) => ({
    id: r.id,
    key: "category" in r ? txKey(r.date, r.category, r.htCents, r.vatCents, r.subtotals) : payKey(r.date, (r as ReportedPayment).subtotals),
  }));
  const ids: number[] = [];
  for (const raw of payload) {
    let key: string;
    if (kind === "TRANSACTIONS") {
      const b = raw as B2cTransactionBody;
      key = txKey(
        b.date,
        b.category_code,
        c(b.tax_exclusive_amount),
        c(b.tax_total),
        b.tax_subtotals.map((s) => ({ vatBp: c(s.tax_percent), htCents: c(s.taxable_amount), vatCents: c(s.tax_total) })),
      );
    } else {
      const b = raw as B2cPaymentBody;
      key = payKey(
        b.date,
        b.subtotals.map((s) => ({ vatBp: c(s.tax_percent), amountCents: c(s.amount) })),
      );
    }
    const i = pool.findIndex((p) => p.key === key && !ids.includes(p.id));
    if (i < 0) return null;
    ids.push(pool[i]!.id);
  }
  return ids.length > 0 ? ids : null;
}
