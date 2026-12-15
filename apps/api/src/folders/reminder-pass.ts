import { listOrgsWithFolderWork, orgTerritory, prepareFolderReminders, withOrgContext, type Db } from "@timbak/db";
import { isReminderHour, localDate } from "@timbak/shared";

/*
 * Passage horaire des relances de dossiers incomplets (T3.3 PR 2b, tâche 10, ADR-042). Même règle que les relances
 * d'impayés (ADR-035) : chaque entreprise à son heure locale (≥ 08:00), « aujourd'hui » au fuseau de son territoire,
 * préparation seulement (niveau 2), aucun appel à l'assistant. Seuls des identifiants et des nombres sont journalisés.
 */
type Log = (event: string, fields?: Record<string, string | number>) => void;
export interface FolderReminderPassDeps {
  db: Db;
  now: () => Date;
  /** Entreprises à parcourir ; par défaut la fonction `folderjobs_private` (tests : liste fixée). */
  orgs?: () => Promise<string[]>;
  log?: Log;
}

export async function runFolderReminderPass(deps: FolderReminderPassDeps): Promise<{ orgs: number; prepared: number }> {
  const log = deps.log ?? (() => {});
  const now = deps.now();
  const orgs = await (deps.orgs ?? (() => listOrgsWithFolderWork(deps.db, now)))();
  let visited = 0;
  let prepared = 0;
  for (const orgId of orgs) {
    try {
      const n = await withOrgContext(deps.db, { orgId, role: "SYSTEM" }, async (tx) => {
        const territory = await orgTerritory(tx);
        if (!isReminderHour(now, territory)) return null;
        return (await prepareFolderReminders(tx, localDate(now, territory), territory, now)).prepared;
      });
      if (n === null) continue;
      visited++;
      prepared += n;
    } catch (e) {
      log("relances_dossiers_en_erreur", { orgId, error: e instanceof Error ? e.name : "inconnue" });
    }
  }
  return { orgs: visited, prepared };
}
