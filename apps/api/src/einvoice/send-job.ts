import { cancelQueuedOutgoing, claimOutgoing, fullyCancelled, getConnection, getFrozenInvoice, getInvoicePdf, keepOutgoingFile, outgoingInvoiceId, settleOutgoing, withOrgContext } from "@timbak/db";
import type { PlatformError } from "../providers/einvoice.js";
import { enInvoiceOf, type OutgoingDeps } from "./outgoing-input.js";
import { freshTokens, markUnauthorized, withOrgSyncLock } from "./tokens.js";

/*
 * Dépôt d'une de nos factures (T2.4 étape 3b, ADR-033). Un seul essai : la ligne est réclamée (« incertaine ») avant
 * tout appel, le fichier officiel est gardé AVANT le dépôt, et un dépôt dont on ne sait pas s'il est arrivé n'est
 * jamais refait tout seul (la lecture suivante le retrouve parmi nos factures déposées, ou le déclare pas envoyé).
 * Sérialisé avec la lecture et le renouvellement du jeton (`withOrgSyncLock`). Journaux : identifiants seulement.
 */

export type OutgoingJobResult = { retryAt: Date } | "DEPOSEE" | "PAS_ENVOYEE" | "INCERTAIN" | "SKIPPED" | "ANNULE";
const BUSY_RETRY_MS = 5_000;

export const FAILURES = {
  NO_COPY: "Cette facture ne peut pas partir par la plateforme : envoyez-la par email.",
  RECONNECT: "Le branchement à la plateforme est à refaire.",
  REFUSED: "La plateforme a refusé la facture.",
  DOWN: "La plateforme n'a pas répondu.",
} as const;

const failureOf = (e: PlatformError["error"]): string => (e === "NON_AUTORISE" ? FAILURES.RECONNECT : e === "REFUSE" ? FAILURES.REFUSED : FAILURES.DOWN);

export async function runOutgoing(deps: OutgoingDeps, orgId: string, outgoingId: string): Promise<OutgoingJobResult> {
  const r = await withOrgSyncLock(deps.db, orgId, () => depositLocked(deps, orgId, outgoingId));
  return r === "OCCUPE" ? { retryAt: new Date(deps.now().getTime() + BUSY_RETRY_MS) } : r;
}

/** Dépôt, verrou de l'entreprise déjà tenu (tâche dédiée ou lecture planifiée). */
export async function depositLocked(deps: OutgoingDeps, orgId: string, outgoingId: string): Promise<Exclude<OutgoingJobResult, { retryAt: Date }>> {
  const sys = { orgId, role: "SYSTEM" as const };
  // Contrôles avant de réclamer (décisions du 14/12) : branchement « à reconnecter » → le dépôt attend la reconnexion
  // (la lecture planifiée le relance) ; facture entièrement annulée par avoir entre-temps → dépôt annulé, aucun appel.
  const pre = await withOrgContext(deps.db, sys, async (tx) => {
    const invoiceId = await outgoingInvoiceId(tx, outgoingId);
    return { conn: await getConnection(tx), cancelled: invoiceId ? await fullyCancelled(tx, invoiceId) : false };
  });
  if (pre.conn?.state === "A_RECONNECTER") return "SKIPPED";
  if (pre.cancelled) return (await withOrgContext(deps.db, sys, (tx) => cancelQueuedOutgoing(tx, outgoingId, deps.now()))) ? "ANNULE" : "SKIPPED";
  const claimed = await withOrgContext(deps.db, sys, (tx) => claimOutgoing(tx, outgoingId, deps.now()));
  if (!claimed) return "SKIPPED";
  const fail = async (reason: string) => {
    await withOrgContext(deps.db, sys, (tx) => settleOutgoing(tx, outgoingId, { failed: reason }, deps.now()));
    return "PAS_ENVOYEE" as const;
  };
  const input = await withOrgContext(deps.db, sys, async (tx) => ({
    conn: await getConnection(tx),
    frozen: await getFrozenInvoice(tx, claimed.invoiceId),
    pdf: await getInvoicePdf(tx, claimed.invoiceId),
  }));
  if (!input.conn || input.conn.state !== "ACTIF") return fail(FAILURES.RECONNECT);
  if (!input.frozen || !input.pdf || !input.frozen.client.siren) return fail(FAILURES.NO_COPY);

  const t = await freshTokens(deps, orgId);
  if ("error" in t) return fail(failureOf(t.error));
  const en = enInvoiceOf(input.frozen, input.conn.env, input.conn.siren);
  const file = await deps.platform.convert(t, en, new Uint8Array(input.pdf.pdf));
  if ("error" in file) {
    if (file.error === "NON_AUTORISE") await markUnauthorized(deps, orgId, t);
    return fail(failureOf(file.error));
  }
  // Le document officiel est gardé avant le dépôt : jamais perdu, même si la réponse du dépôt se perd.
  await withOrgContext(deps.db, sys, (tx) => keepOutgoingFile(tx, outgoingId, file.bytes));
  const sent = await deps.platform.send(t, file.bytes, outgoingId);
  if ("id" in sent) {
    await withOrgContext(deps.db, sys, (tx) => settleOutgoing(tx, outgoingId, { deposited: { platformId: sent.id } }, deps.now()));
    return "DEPOSEE";
  }
  if (sent.error === "INCERTAIN") return "INCERTAIN";
  if (sent.error === "NON_AUTORISE") await markUnauthorized(deps, orgId, t);
  return fail(failureOf(sent.error));
}
