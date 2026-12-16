import { z } from "zod";
import type { ConservationLine } from "../conservation/conservation.js";
import { HOME_FAMILY_ORDER, type HomeCandidate, type HomeFamily } from "./home.js";

/* Échanges de l'accueil (T4.2, ADR-046). */

export const homeFamilySchema = z.enum(HOME_FAMILY_ORDER);

/** `POST /home/hide` : une famille, 1 à 20 sujets. */
export const homeHideSchema = z
  .object({
    family: homeFamilySchema,
    subjects: z.array(z.string().min(1).max(100)).min(1).max(20),
  })
  .strict();
export type HomeHideInput = z.infer<typeof homeHideSchema>;

export interface HomeDto {
  today: string;
  timeZone: string;
  workingDay: boolean;
  briefing: boolean;
  radar: boolean;
  nextBoundary: string | null;
  serverNow: string;
  missionsToday: number;
  /** Actions à valider (carte existante + R9). */
  pendingActions: { id: string; createdAt: string }[];
  newRequestIds: string[];
  radarCandidates: HomeCandidate[];
  agendaStale: { label: string; since: string } | null;
  hidden: { family: HomeFamily; subject: string }[];
  /** Avis de conservation ouverts (T4.3 1b, ADR-048) : ce qui sera effacé et quand. */
  conservation: ConservationNoticeDto[];
}

/** Un avis de conservation, libellés relus à l'affichage ; aussi la réponse de `GET /conservation`. */
export interface ConservationNoticeDto {
  id: string;
  purgeOn: string;
  lines: ConservationLine[];
}

/** `POST /missions/:id/delay-notice` : l'action créée ou celle du jour déjà là. */
export interface DelayNoticeDto {
  actionId: string;
  payloadSha256: string;
  status: "PENDING_APPROVAL" | "APPROVED" | "EXECUTING" | "DONE";
}
