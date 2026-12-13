import type { AiBudgetDto } from "@timbak/shared";
import { Card } from "./shadcn/card.js";
import { SecondaryButton } from "./ui.js";

/** Clé de masquage sur l'appareil : « Compris » masque la carte jusqu'au palier suivant ou au mois suivant. */
export const budgetCardKey = (b: Pick<AiBudgetDto, "month" | "state">) => `timbak.budgetCard.${b.month}.${b.state}`;

/** Carte calme (ambre, jamais rouge) quand l'assistant a utilisé 80 % ou 100 % de son budget du mois (T1.3, ADR-011). */
export function BudgetCard(props: { budget: AiBudgetDto; onDismiss: () => void }) {
  const capped = props.budget.state === "DEPASSE";
  return (
    <Card className="border-status-pending/40">
      <p className="text-base font-semibold text-status-pending">{capped ? "Assistant : budget du mois atteint" : "Assistant : 80 % du budget du mois utilisé"}</p>
      <p className="text-base text-text-body">
        {capped ? "Les briefings automatiques reprendront le 1er. Factures, planning et remontées terrain continuent toujours." : "Factures, planning et remontées terrain continuent toujours."}
      </p>
      <SecondaryButton onClick={props.onDismiss}>Compris</SecondaryButton>
    </Card>
  );
}
