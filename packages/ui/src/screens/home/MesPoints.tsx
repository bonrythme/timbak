import type { AiBudgetDto, HomeCandidate, HomeTarget } from "@timbak/shared";
import { Screen, SecondaryButton } from "../../components/ui.js";
import { HOME_TEXT, HomeCard } from "./HomeCard.js";

/** « Mes points du jour » : toutes les cartes, même ordre et mêmes gestes que l'accueil. */
export function MesPoints(props: { cards: HomeCandidate[]; canHide: boolean; budget: AiBudgetDto | null; onTarget: (t: HomeTarget) => void; onHide: (c: HomeCandidate) => void; onDismissBudget: () => void; onBack: () => void }) {
  return (
    <Screen title={HOME_TEXT.allTitle}>
      {props.cards.length === 0 && <p className="text-base text-text-body">{HOME_TEXT.allEmpty}</p>}
      {props.cards.map((c) => (
        <HomeCard key={`${c.family}|${c.subjects.join(",")}`} card={c} budget={props.budget} canHide={props.canHide} onTarget={props.onTarget} onHide={props.onHide} onDismissBudget={props.onDismissBudget} />
      ))}
      <SecondaryButton onClick={props.onBack}>{HOME_TEXT.back}</SecondaryButton>
    </Screen>
  );
}
