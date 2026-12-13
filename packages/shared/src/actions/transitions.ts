/** Statuts d'une action à valider (T1.2, ADR-022). Liste identique à la colonne `status` de la base. */
export const ACTION_STATUSES = ["PENDING_APPROVAL", "APPROVED", "EXECUTING", "DONE", "FAILED", "REJECTED"] as const;
export type ActionStatus = (typeof ACTION_STATUSES)[number];

const NEXT: Record<ActionStatus, readonly ActionStatus[]> = {
  PENDING_APPROVAL: ["APPROVED", "REJECTED"],
  // [Annuler] ramène à « À valider » (choix de Nicolas, 13/12) ; sinon le worker la réclame.
  APPROVED: ["PENDING_APPROVAL", "EXECUTING"],
  EXECUTING: ["DONE", "FAILED"],
  DONE: [],
  FAILED: [],
  REJECTED: [],
};

/** Même règle que le déclencheur `pending_actions_guard` (migration 0006). */
export function canTransition(from: ActionStatus, to: ActionStatus): boolean {
  return NEXT[from].includes(to);
}
