import { claimStatusRequest, loadStatusRequest, settleStatusRequest, withOrgContext, type StatusOutcome } from "@timbak/db";
import { statusCodeFor } from "@timbak/shared";
import type { StatusToSend } from "../providers/einvoice.js";
import { freshTokens, markUnauthorized, withOrgSyncLock, type EinvoiceDeps } from "./tokens.js";

/*
 * Envoi d'un statut (C'est bon, Refuser, Je l'ai payée) à l'heure prévue, 5 secondes après le clic (T2.4 étape 3a,
 * ADR-032). Un seul essai : un envoi dont on ne sait pas s'il est parti devient « à vérifier » et n'est jamais refait
 * tout seul (il est tranché par les statuts lus ensuite). Sérialisé avec la lecture et le renouvellement du jeton
 * (`withOrgSyncLock`) : le jeton de renouvellement, à usage unique, n'est jamais utilisé deux fois.
 */

export type StatusJobResult = { retryAt: Date } | "ENVOYEE" | "REFUSEE_PAR_PLATEFORME" | "INCERTAINE" | "SKIPPED";
const BUSY_RETRY_MS = 5_000;

export async function runStatusRequest(deps: EinvoiceDeps, orgId: string, requestId: string): Promise<StatusJobResult> {
  const r = await withOrgSyncLock(deps.db, orgId, () => runLocked(deps, orgId, requestId));
  return r === "OCCUPE" ? { retryAt: new Date(deps.now().getTime() + BUSY_RETRY_MS) } : r;
}

async function runLocked(deps: EinvoiceDeps, orgId: string, requestId: string): Promise<StatusJobResult> {
  const sys = { orgId, role: "SYSTEM" as const };
  const req = await withOrgContext(deps.db, sys, (tx) => loadStatusRequest(tx, requestId));
  if (!req || req.state !== "EN_ATTENTE") return "SKIPPED";
  if (deps.now() < req.executeAt) return { retryAt: req.executeAt };

  // Réservée avant l'appel : passée « à vérifier », plus rien ne la touche (ni [Annuler], ni une tâche rejouée après
  // un arrêt brutal). Si le processus meurt pendant l'appel, elle reste « à vérifier » et n'est jamais renvoyée seule.
  const claimed = await withOrgContext(deps.db, sys, (tx) => claimStatusRequest(tx, requestId, deps.now()));
  if (!claimed) return "SKIPPED";
  const settle = async (outcome: StatusOutcome) => {
    await withOrgContext(deps.db, sys, (tx) => settleStatusRequest(tx, requestId, outcome, deps.now()));
    return outcome.state;
  };
  const t = await freshTokens(deps, orgId);
  // Rien n'est parti : « pas envoyé », [Réessayer] possible.
  if ("error" in t) return settle({ state: "REFUSEE_PAR_PLATEFORME" });

  const send: StatusToSend = { invoiceId: req.platformInvoiceId, code: statusCodeFor(req.kind) };
  if (req.kind === "REFUSEE" && req.reasonCode) send.reasonCode = req.reasonCode;
  if (req.kind === "REFUSEE" && req.note) send.note = req.note;
  if (req.kind === "PAYEE" && req.paidOn) send.paidOn = req.paidOn;
  const r = await deps.platform.sendStatus(t, send);
  if ("ok" in r) return settle({ state: "ENVOYEE", eventId: r.eventId });
  if (r.error === "INCERTAIN") return settle({ state: "INCERTAINE" });
  if (r.error === "NON_AUTORISE") await markUnauthorized(deps, orgId, t);
  return settle({ state: "REFUSEE_PAR_PLATEFORME" });
}
