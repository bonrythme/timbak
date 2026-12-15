import { spokenBy, suggestionCard, type CardPrimary, type MissionStatus, type SuggestionDTO } from "@timbak/shared";
import { Button } from "../../components/shadcn/button.js";
import { cardButton } from "./report-text.js";

/**
 * Carte à valider sous un vocal (T3.2 étape 2) : ce que le vocal semble dire, d'après qui, un seul bouton principal
 * et [Écarter]. Rien n'est fait tant que le dirigeant n'a pas cliqué.
 */
export function SuggestionCard(props: { suggestion: SuggestionDTO; missionStatus: MissionStatus; authorName: string; feminine: boolean; busy: boolean; onPrimary: (primary: CardPrimary) => void; onDismiss: () => void }) {
  const s = props.suggestion;
  const card = suggestionCard(s, { status: props.missionStatus });
  const amber = card.tone === "ambre";
  return (
    <div role="group" aria-label="À valider" className={`flex flex-col gap-2 rounded-[16px] border p-3 ${amber ? "border-status-pending/60" : "border-[var(--border-card)]"} bg-chrome-surface`}>
      {card.title !== s.summary && <p className={`text-base font-semibold ${amber ? "text-status-pending" : "text-text-primary"}`}>{card.title}</p>}
      <p className="text-base text-text-primary">« {s.summary} »</p>
      <p className="text-base text-text-muted">{spokenBy(props.authorName).source}</p>
      <div className="flex flex-wrap gap-2">
        {/* Un seul bouton principal par écran (CLAUDE.md § 7) : celui du bas de la fiche ; la carte garde un bouton plein contour. */}
        <Button variant="secondary" disabled={props.busy} onClick={() => props.onPrimary(card.primary)}>
          {cardButton(card.primary, props.feminine)}
        </Button>
        <Button variant="link" disabled={props.busy} onClick={props.onDismiss}>
          Écarter
        </Button>
      </div>
    </div>
  );
}
