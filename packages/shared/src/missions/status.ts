export const MISSION_STATUSES = ["A_FAIRE", "COMMENCEE", "TERMINEE", "ANNULEE"] as const;
export type MissionStatus = (typeof MISSION_STATUSES)[number];
export const OPEN_MISSION_STATUSES: readonly MissionStatus[] = ["A_FAIRE", "COMMENCEE"];

const ALLOWED: Record<MissionStatus, readonly MissionStatus[]> = {
  A_FAIRE: ["COMMENCEE", "TERMINEE", "ANNULEE"],
  COMMENCEE: ["TERMINEE", "ANNULEE"],
  TERMINEE: ["COMMENCEE"],
  /** Rouvrir une mission annulée : COMMENCEE si elle avait commencé, sinon A_FAIRE (vérifié par applyTransition). */
  ANNULEE: ["COMMENCEE", "A_FAIRE"],
};

export function canChangeMissionStatus(from: MissionStatus, to: MissionStatus): boolean {
  return ALLOWED[from].includes(to);
}

export interface MissionDates {
  status: MissionStatus;
  startedAt: Date | null;
  closedAt: Date | null;
}

export class TransitionError extends Error {
  constructor(from: MissionStatus, to: MissionStatus) {
    super(`Transition interdite : ${from} → ${to}`);
    this.name = "TransitionError";
  }
}

/**
 * Effet d'un changement de statut : `startedAt` posé au premier passage en COMMENCEE ou TERMINEE (ajustement 3 :
 * A_FAIRE → TERMINEE direct), `closedAt` posé à la clôture et effacé à la réouverture. Une annulée rouverte revient
 * en COMMENCEE seulement si elle avait commencé, sinon en A_FAIRE.
 */
export function applyTransition(m: MissionDates, to: MissionStatus, now: Date): MissionDates {
  if (!canChangeMissionStatus(m.status, to)) throw new TransitionError(m.status, to);
  if (m.status === "ANNULEE") {
    const expected: MissionStatus = m.startedAt ? "COMMENCEE" : "A_FAIRE";
    if (to !== expected) throw new TransitionError(m.status, to);
  }
  const startedAt = m.startedAt ?? (to === "COMMENCEE" || to === "TERMINEE" ? now : null);
  const closedAt = to === "TERMINEE" || to === "ANNULEE" ? now : null;
  return { status: to, startedAt, closedAt };
}

/** Statut atteint par « Rouvrir » depuis une mission close. */
export function reopenTarget(m: { status: MissionStatus; startedAt: Date | string | null }): MissionStatus | null {
  if (m.status === "TERMINEE") return "COMMENCEE";
  if (m.status === "ANNULEE") return m.startedAt ? "COMMENCEE" : "A_FAIRE";
  return null;
}
