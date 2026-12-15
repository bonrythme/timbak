/** Mise en file de l'avis automatique sur un fichier déposé (T3.3 étape 2, ADR-042). Délai en millisecondes. */
export type FolderEnqueue = (job: { orgId: string; fileId: string }, delayMs?: number) => Promise<void>;
