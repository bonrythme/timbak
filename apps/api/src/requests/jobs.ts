/** Mise en file de la lecture d'une demande par l'assistant (tâche `demande_lecture`, T4.1 étape 2, ADR-045). */
export type RequestEnqueue = (job: { orgId: string; requestId: string; manual?: boolean }) => Promise<void>;
