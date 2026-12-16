import { listOrgsWithRequestWork, purgeRequests, withOrgContext, type Db } from "@timbak/db";

/*
 * Effacements planifiés des demandes (T4.1 étape 2, PR 2b, ADR-045), chaque nuit à 03:15 heure de Paris : brut des
 * emails à 30 jours, demandes indésirables à 30 jours, demandes sans suite et traces d'emails à 12 mois, compteurs de plus de 7 jours.
 * Entreprise par entreprise sous SYSTEM (liste par `request_private.orgs_with_request_work`) ; une panne n'arrête pas
 * les suivantes ; le journal ne porte que des nombres.
 */
type Log = (event: string, fields?: Record<string, string | number>) => void;

export async function runRequestPurge(deps: { db: Db; now: () => Date; log?: Log; orgs?: () => Promise<string[]> }): Promise<{ orgs: number; raw: number; requests: number; counts: number; emails: number }> {
  const log = deps.log ?? (() => {});
  const orgs = await (deps.orgs ?? (() => listOrgsWithRequestWork(deps.db)))();
  const total = { orgs: orgs.length, raw: 0, requests: 0, counts: 0, emails: 0 };
  for (const orgId of orgs) {
    try {
      const r = await withOrgContext(deps.db, { orgId, role: "SYSTEM" }, (tx) => purgeRequests(tx, deps.now()));
      total.raw += r.raw;
      total.requests += r.requests;
      total.counts += r.counts;
      total.emails += r.emails;
    } catch (e) {
      log("demandes_purge_erreur", { orgId, error: e instanceof Error ? e.name : "inconnue" });
    }
  }
  return total;
}
