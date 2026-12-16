import type { ConservationNoticeDto } from "../heartbeat/api.js";
import type { HomeCandidate, HomeTarget } from "../heartbeat/home.js";
import type { TradePack } from "../onboarding/trade-pack.js";
import { noticeTitle, type ConservationLine } from "./conservation.js";

/* Carte d'accueil des avis de conservation (T4.3 1b, ADR-048) : une par avis, ton « en attente », masquable. */

export const CONSERVATION_CARD_TEXT = "Pour les garder, enregistrez-les sur votre ordinateur avant cette date.";
export const CONSERVATION_MANY_TITLE = "Des fichiers anciens seront bientôt effacés.";

/** Un seul élément : sa fiche (mission ou dossier) ; sinon l'écran « Ce qui sera effacé ». */
function targetOf(lines: readonly ConservationLine[]): HomeTarget {
  const only = lines.length === 1 ? lines[0] : undefined;
  if (only && (only.kind === "PHOTOS" || only.kind === "VOCAUX")) return { screen: "mission", id: only.id };
  if (only && only.kind === "DOSSIER") return { screen: "dossier", id: only.id };
  return { screen: "a-effacer" };
}

export function conservationCandidates(notices: readonly ConservationNoticeDto[], pack: TradePack | null): HomeCandidate[] {
  return notices
    .filter((n) => n.lines.length > 0)
    .map((n) => ({
      family: "CONSERVATION" as const,
      subjects: [`avis:${n.id}`],
      tone: "pending" as const,
      hideable: true,
      title: [noticeTitle(n.lines, n.purgeOn, pack)],
      text: CONSERVATION_CARD_TEXT,
      action: { label: "Voir", to: targetOf(n.lines) },
      many: { title: [CONSERVATION_MANY_TITLE], text: CONSERVATION_CARD_TEXT, action: { label: "Voir", to: { screen: "a-effacer" } } },
    }));
}
