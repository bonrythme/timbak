import { getConnection, ingestEvents, ingestReceived, markStaleRequestsUncertain, markSynced, setConnectionState, withOrgContext, type ConnectionState, type IncomingItem } from "@timbak/db";
import { readReceivedInvoice } from "@timbak/shared";
import type { EInvoicePlatform, PlatformError, PlatformTokens } from "../providers/einvoice.js";
import { todayInParis } from "../routes/tax-data.js";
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
const LIVE: ConnectionState[] = ["EN_VERIFICATION", "NON_INSCRIT", "ACTIF"];

export type SyncResult = { invoices: number; events: number } | { error: PlatformError["error"] | "OCCUPE" | "AUCUNE" };

export async function syncOrg(deps: EinvoiceDeps & { log?: (event: string, fields?: Record<string, string | number>) => void }, orgId: string): Promise<SyncResult> {
  const r = await withOrgSyncLock(deps.db, orgId, () => syncLocked(deps, orgId));
  return r === "OCCUPE" ? { error: "OCCUPE" } : r;
}

async function syncLocked(deps: EinvoiceDeps & { log?: (event: string, fields?: Record<string, string | number>) => void }, orgId: string): Promise<SyncResult> {
  const sys = { orgId, role: "SYSTEM" as const };
  const conn = await withOrgContext(deps.db, sys, (tx) => getConnection(tx));
  if (!conn || !LIVE.includes(conn.state)) return { error: "AUCUNE" };
  const t = await freshTokens(deps, orgId);
  if ("error" in t) return t;
  const fail = async (e: PlatformError): Promise<SyncResult> => {
    if (e.error === "NON_AUTORISE") await markUnauthorized(deps, orgId);
    return e;
  };
  const setState = (s: Exclude<ConnectionState, "DEBRANCHE">) => withOrgContext(deps.db, sys, (tx) => setConnectionState(tx, s, deps.now()));

  // Étapes du branchement : contrôle d'identité, puis inscription à l'annuaire (ou reprise depuis une autre plateforme).
  if (conn.state === "EN_VERIFICATION") {
    const s = await deps.platform.session(t);
    if ("error" in s) return fail(s);
    if (s.verification === "EN_COURS") return { invoices: 0, events: 0 };
    if (s.verification === "REFUSEE") {
      await setState("A_RECONNECTER");
      return { error: "NON_AUTORISE" };
    }
  }
  if (conn.state !== "ACTIF") {
    const owner = await deps.platform.directoryOwner(t, conn.siren);
    if (typeof owner === "object") return fail(owner);
    if (owner === "AUCUNE" && conn.state === "EN_VERIFICATION") {
      const reg = await deps.platform.registerDirectory(t, conn.siren, todayInParis(deps.now()));
      if ("error" in reg) return fail(reg);
      await setState("ACTIF");
    } else if (owner === "NOUS") await setState("ACTIF");
    else await setState("NON_INSCRIT");
  }

  // Factures.
  let invoices = 0;
  let cursor = conn.invoiceCursor;
  for (let p = 0; p < MAX_PAGES; p++) {
    const list = await deps.platform.listIncoming(t, cursor, PAGE);
    if ("error" in list) return fail(list);
    const items: IncomingItem[] = [];
    let last = cursor;
    let stop: PlatformError | null = null;
    for (const inv of list.invoices) {
      const got = await fetchFiles(deps.platform, t, inv.id);
      if (got !== "IGNOREE" && "error" in got) {
        stop = got;
        break;
      }
      if (got !== "IGNOREE") items.push({ platformInvoiceId: inv.id, receivedAt: inv.createdAt, fields: readReceivedInvoice(inv.en), ...got });
      else deps.log?.("facture_ignoree", { orgId, platformInvoiceId: inv.id });
      last = inv.id;
    }
    if (last !== null && last !== cursor) {
      invoices += (await ingestReceived(deps.db, orgId, items, last)).inserted;
      cursor = last;
    }
    if (stop) return fail(stop);
    if (!list.hasAfter) break;
  }

  // Statuts. Filet d'abord : un envoi resté « en attente » 2 minutes après son heure a perdu son réveil (ou la tâche
  // s'est arrêtée en plein envoi) : il devient « à vérifier », et les statuts lus juste après le tranchent.
  const now = deps.now();
  await markStaleRequestsUncertain(deps.db, orgId, new Date(now.getTime() - STALE_MS), now);
  let events = 0;
  let evCursor = conn.eventCursor;
  let complete = false;
  for (let p = 0; p < MAX_PAGES; p++) {
    const list = await deps.platform.listEvents(t, evCursor, PAGE);
    if ("error" in list) return fail(list);
    if (list.events.length) {
      const last = list.events[list.events.length - 1]!.id;
      events += (await ingestEvents(deps.db, orgId, list.events.map((e) => ({ platformEventId: e.id, platformInvoiceId: e.invoiceId, code: e.code, at: e.at })), last)).inserted;
      evCursor = last;
    }
    if (!list.hasAfter) {
      complete = true;
      break;
    }
  }
  // « Lecture complète » : sert à débloquer un envoi incertain qu'elle n'a pas montré.
  if (complete) await markSynced(deps.db, orgId, deps.now());
  return { invoices, events };
}

/**
 * Les deux fichiers d'une facture. Fichier d'origine refusé (trop gros, type inconnu) → facture ignorée (journalisée) ;
 * lisible refusé → l'origine sert de lisible. Panne ou accès refusé → arrêt de la page.
 */
async function fetchFiles(platform: EInvoicePlatform, t: PlatformTokens, id: number): Promise<Pick<IncomingItem, "original" | "readable"> | "IGNOREE" | PlatformError> {
  const original = await platform.file(t, id, "ORIGINAL");
  if ("error" in original) return original.error === "REFUSE" ? "IGNOREE" : original;
  const readable = await platform.file(t, id, "LISIBLE");
  if ("error" in readable && readable.error !== "REFUSE") return readable;
  return { original, readable: "error" in readable ? original : readable };
}
