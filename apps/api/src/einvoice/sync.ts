import {
  advanceOutCursor,
  claimPaymentReport,
  dueOutgoing,
  duePaymentReports,
  getOutCursor,
  ingestOutgoingEvents,
  resolveUncertain,
  settlePaymentReport,
  uncertainOutgoing,
} from "@timbak/db";
import { getConnection, ingestEvents, ingestReceived, listMissingFiles, markStaleRequestsUncertain, markSynced, storeReceivedFiles, setConnectionState, withOrgContext, type ConnectionState, type IncomingItem } from "@timbak/db";
import { readReceivedInvoice } from "@timbak/shared";
import type { EInvoicePlatform, PlatformError, PlatformTokens } from "../providers/einvoice.js";
import { todayInParis } from "../routes/tax-data.js";
import { ensureVatRegime } from "./report-job.js";
import { depositLocked } from "./send-job.js";
import { freshTokens, markUnauthorized, withOrgSyncLock, type EinvoiceDeps } from "./tokens.js";

/*
 * Lecture planifiée des factures reçues et des statuts (T2.4 étape 3a, ADR-032). Une seule lecture à la fois par
 * entreprise (`withOrgSyncLock`) ; pages de 100, 10 au plus par passage ; chaque page est écrite avec son curseur
 * dans la même transaction : une lecture interrompue reprend sans doublon ni perte. Le contenu des factures est une
 * donnée, recopiée par le code, jamais interprétée ni envoyée à l'assistant.
 */

const PAGE = 100;
const MAX_PAGES = 10;
const STALE_MS = 2 * 60_000;
const RETRY_FILES = 20;
const RETRY_FILES_MS = 31 * 24 * 60 * 60_000;
const LIVE: ConnectionState[] = ["EN_VERIFICATION", "NON_INSCRIT", "ACTIF"];
/** Étape 3b : dépôts relancés et « Encaissée » envoyés, au plus, par passage. */
const OUT_BATCH = 20;

export type SyncResult = { invoices: number; events: number } | { error: PlatformError["error"] | "OCCUPE" | "AUCUNE" };

export async function syncOrg(deps: EinvoiceDeps & { log?: (event: string, fields?: Record<string, string | number>) => void }, orgId: string): Promise<SyncResult> {
  const r = await withOrgSyncLock(deps.db, orgId, () => syncLocked(deps, orgId));
  return r === "OCCUPE" ? { error: "OCCUPE" } : r;
}

async function syncLocked(deps: EinvoiceDeps & { log?: (event: string, fields?: Record<string, string | number>) => void }, orgId: string): Promise<SyncResult> {
  const sys = { orgId, role: "SYSTEM" as const };
  const conn = await withOrgContext(deps.db, sys, (tx) => getConnection(tx));
  if (!conn || !LIVE.includes(conn.state)) return { error: "AUCUNE" };
  // Filet d'abord : un envoi resté « en attente » 2 minutes après son heure a perdu son réveil ; il devient « à
  // vérifier », jamais renvoyé seul, et les statuts lus plus bas le tranchent.
  const start = deps.now();
  await markStaleRequestsUncertain(deps.db, orgId, new Date(start.getTime() - STALE_MS), start);

  // Jeton relu (et renouvelé s'il expire bientôt) avant chaque appel : une longue lecture ne tombe jamais sur un jeton
  // expiré, qu'on prendrait pour un accès retiré.
  let t: PlatformTokens = { accessToken: "", refreshToken: "", accessExpiresAt: "" };
  const tok = async (): Promise<PlatformError | null> => {
    const r = await freshTokens(deps, orgId);
    if ("error" in r) return r;
    t = r;
    return null;
  };
  const fail = async (e: PlatformError): Promise<SyncResult> => {
    if (e.error === "NON_AUTORISE") await markUnauthorized(deps, orgId, t);
    return e;
  };
  const setState = (st: Exclude<ConnectionState, "DEBRANCHE">) => withOrgContext(deps.db, sys, (tx) => setConnectionState(tx, st, deps.now()));
  const first = await tok();
  if (first) return first;

  // Étapes du branchement : contrôle d'identité, puis inscription à l'annuaire (ou reprise depuis une autre plateforme).
  if (conn.state === "EN_VERIFICATION") {
    const v = await deps.platform.session(t);
    if ("error" in v) return fail(v);
    if (v.verification === "EN_COURS") return { invoices: 0, events: 0 };
    if (v.verification === "REFUSEE") {
      await setState("A_RECONNECTER");
      return { error: "NON_AUTORISE" };
    }
  }
  let active = conn.state === "ACTIF";
  if (conn.state !== "ACTIF") {
    const owner = await deps.platform.directoryOwner(t, conn.siren);
    if (typeof owner === "object") return fail(owner);
    if (owner === "AUCUNE" && conn.state === "EN_VERIFICATION") {
      const reg = await deps.platform.registerDirectory(t, conn.siren, todayInParis(deps.now()));
      if ("error" in reg) return fail(reg);
      await setState("ACTIF");
      active = true;
    } else if (owner === "NOUS") {
      await setState("ACTIF");
      active = true;
    } else await setState("NON_INSCRIT");
  }

  // Étape 3b (ADR-033), avant toute lecture de statuts : (1) dépôts restés en attente (réveil perdu) déposés ;
  // (2) dépôts incertains tranchés en relisant nos factures déposées, pour que leurs statuts ne soient jamais sautés.
  if (active) {
    const due = await withOrgContext(deps.db, sys, (tx) => dueOutgoing(tx, deps.now(), OUT_BATCH));
    for (const id of due) await depositLocked({ ...deps }, orgId, id);
    const resolved = await resolveDeposits(deps, orgId, tok, () => t);
    if (resolved) return fail(resolved);
    // Étape 3c (ADR-034) : régime de TVA envoyé dès l'activation et après chaque changement de réglage.
    const e = await tok();
    if (e) return fail(e);
    const vr = await ensureVatRegime(deps, orgId, t);
    if (vr && vr !== "RYTHME_TVA" && vr.error === "NON_AUTORISE") return fail(vr);
  }

  // Documents manquants (plateforme en panne ou refus la dernière fois) : repris, 20 au plus, factures du mois.
  const missing = await listMissingFiles(deps.db, orgId, new Date(start.getTime() - RETRY_FILES_MS), RETRY_FILES);
  for (const m of missing) {
    const e = await tok();
    if (e) return fail(e);
    const got = await fetchFiles(deps.platform, t, m.platformInvoiceId);
    if ("error" in got) return fail(got);
    if (got.down) break;
    if (got.original) await storeReceivedFiles(deps.db, orgId, m.id, got.original, got.readable ?? got.original);
  }

  // Factures : chacune est gardée, même sans document ; une page s'écrit avec son curseur, en une fois.
  let invoices = 0;
  let cursor = conn.invoiceCursor;
  for (let p = 0; p < MAX_PAGES; p++) {
    const e = await tok();
    if (e) return fail(e);
    const list = await deps.platform.listIncoming(t, cursor, PAGE);
    if ("error" in list) return fail(list);
    const items: IncomingItem[] = [];
    let last = cursor;
    let stop: PlatformError | null = null;
    let downInRow = 0;
    for (const inv of list.invoices) {
      const te = await tok();
      const got = te ?? (await fetchFiles(deps.platform, t, inv.id));
      if ("error" in got) {
        stop = got;
        break;
      }
      // Pannes de documents en série : la plateforme est sans doute en panne, on s'arrête et on reprendra ici.
      downInRow = got.down ? downInRow + 1 : 0;
      if (downInRow >= 3) {
        stop = { error: "INDISPONIBLE" };
        break;
      }
      delete got.down;
      if (!got.original) deps.log?.("document_manquant", { orgId, platformInvoiceId: inv.id });
      const at = new Date(inv.createdAt);
      items.push({ platformInvoiceId: inv.id, receivedAt: Number.isNaN(at.getTime()) ? deps.now().toISOString() : at.toISOString(), fields: readReceivedInvoice(inv.en), ...got });
      last = inv.id;
    }
    if (last !== null && last !== cursor) {
      invoices += (await ingestReceived(deps.db, orgId, items, last)).inserted;
      cursor = last;
    }
    if (stop) return fail(stop);
    if (!list.hasAfter) break;
  }

  // Statuts.
  let events = 0;
  let evCursor = conn.eventCursor;
  let complete = false;
  for (let p = 0; p < MAX_PAGES; p++) {
    const e = await tok();
    if (e) return fail(e);
    const list = await deps.platform.listEvents(t, evCursor, PAGE);
    if ("error" in list) return fail(list);
    if (list.lastId !== null) {
      // Nos factures d'abord (idempotent), puis les factures reçues avec le curseur : il n'avance qu'après les deux.
      if (active) {
        const mine = list.events.map((x) => ({ platformEventId: x.id, platformInvoiceId: x.invoiceId, code: x.code, at: x.at, ...(x.reasonCode ? { reasonCode: x.reasonCode } : {}), ...(x.note ? { note: x.note } : {}) }));
        events += (await withOrgContext(deps.db, sys, (tx) => ingestOutgoingEvents(tx, mine))).inserted;
      }
      events += (await ingestEvents(deps.db, orgId, list.events.map((x) => ({ platformEventId: x.id, platformInvoiceId: x.invoiceId, code: x.code, at: x.at })), list.lastId)).inserted;
      evCursor = list.lastId;
    }
    if (!list.hasAfter) {
      complete = true;
      break;
    }
  }
  // « Lecture complète » : sert à débloquer un envoi incertain qu'elle n'a pas montré.
  if (complete) await markSynced(deps.db, orgId, deps.now());

  // (5) « Encaissée » dus : un essai chacun, réclamé avant l'appel.
  if (active) {
    const reports = await withOrgContext(deps.db, sys, (tx) => duePaymentReports(tx, OUT_BATCH));
    for (const id of reports) {
      const e = await tok();
      if (e) return fail(e);
      const claimed = await withOrgContext(deps.db, sys, (tx) => claimPaymentReport(tx, id, deps.now()));
      if (!claimed) continue;
      const r = await deps.platform.reportPayment(t, claimed.platformInvoiceId, { amountCents: claimed.amountCents, paidOn: claimed.paidOn });
      // Saturée (429) ou accès refusé (401) : rien n'est parti → remis en attente, et la lecture s'arrête là pour ce passage.
      const notSent = "error" in r && (r.error === "INDISPONIBLE" || r.error === "NON_AUTORISE");
      const outcome = "ok" in r ? ({ state: "ENVOYEE", eventId: r.eventId } as const) : notSent ? ({ state: "EN_ATTENTE" } as const) : r.error === "INCERTAIN" ? ({ state: "INCERTAINE" } as const) : ({ state: "REFUSEE_PAR_PLATEFORME" } as const);
      await withOrgContext(deps.db, sys, (tx) => settlePaymentReport(tx, id, outcome, deps.now()));
      if ("error" in r && r.error === "NON_AUTORISE") return fail(r);
      if (notSent) break;
    }
  }
  return { invoices, events };
}

/** Délai avant de déclarer absent un dépôt incertain (enregistrement en différé côté plateforme). */
const ABSENT_AFTER_MS = 10 * 60_000;

/**
 * Dépôts incertains : nos factures déposées relues depuis le curseur. Retrouvé (même référence Timbak) → déposée ;
 * relecture complète sans lui, réclamé il y a plus de 10 minutes → pas envoyée. Relecture incomplète : rien n'est déclaré absent (repris au passage suivant).
 */
async function resolveDeposits(
  deps: EinvoiceDeps,
  orgId: string,
  tok: () => Promise<PlatformError | null>,
  tokens: () => PlatformTokens,
): Promise<PlatformError | null> {
  const sys = { orgId, role: "SYSTEM" as const };
  const open = await withOrgContext(deps.db, sys, (tx) => uncertainOutgoing(tx));
  if (open.length === 0) return null;
  const pending = new Set(open.map((u) => u.id));
  // Absent seulement s'il a été réclamé il y a plus de 10 minutes : la plateforme peut l'enregistrer en différé,
  // et le déclarer absent trop tôt ferait renvoyer une facture déjà reçue (deux dépôts).
  const oldEnough = new Set(open.filter((u) => u.claimedAt.getTime() <= deps.now().getTime() - ABSENT_AFTER_MS).map((u) => u.id));
  let cursor = await withOrgContext(deps.db, sys, (tx) => getOutCursor(tx));
  let complete = false;
  for (let p = 0; p < MAX_PAGES && pending.size > 0; p++) {
    const e = await tok();
    if (e) return e;
    const list = await deps.platform.listOutgoing(tokens(), cursor, PAGE);
    if ("error" in list) return list;
    for (const inv of list.invoices) {
      if (inv.externalId && pending.has(inv.externalId)) {
        await withOrgContext(deps.db, sys, (tx) => resolveUncertain(tx, inv.externalId!, inv.id, deps.now()));
        pending.delete(inv.externalId);
      }
    }
    if (list.lastId !== null) {
      const last = list.lastId;
      await withOrgContext(deps.db, sys, (tx) => advanceOutCursor(tx, last));
      cursor = last;
    }
    if (!list.hasAfter) {
      complete = true;
      break;
    }
  }
  if (complete) for (const id of pending) if (oldEnough.has(id)) await withOrgContext(deps.db, sys, (tx) => resolveUncertain(tx, id, null, deps.now()));
  return null;
}

/**
 * Les deux fichiers d'une facture. Refus ou panne → facture gardée sans document (repris aux lectures suivantes) ;
 * lisible absent → l'origine sert de lisible. Seul un accès retiré arrête la lecture.
 */
async function fetchFiles(platform: EInvoicePlatform, t: PlatformTokens, id: number): Promise<(Pick<IncomingItem, "original" | "readable"> & { down?: boolean }) | PlatformError> {
  const original = await platform.file(t, id, "ORIGINAL");
  if ("error" in original) return original.error === "NON_AUTORISE" ? original : { down: original.error === "INDISPONIBLE" };
  const readable = await platform.file(t, id, "LISIBLE");
  if ("error" in readable && readable.error === "NON_AUTORISE") return readable;
  return { original, readable: "error" in readable ? original : readable };
}
