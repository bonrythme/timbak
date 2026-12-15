/** Mise en file de l'avis automatique sur un fichier déposé (T3.3 étape 2, ADR-042) ; branchée à la tâche 7. */
export type FolderEnqueue = (job: { orgId: string; fileId: string }) => Promise<void>;
