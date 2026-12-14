import type { AiBudgetDto, Me, OnboardingState } from "@timbak/shared";
import type { ReactNode } from "react";
import { BudgetCard } from "../components/BudgetCard.js";
import { Card } from "../components/shadcn/card.js";
import { PrimaryButton, Screen, SecondaryButton } from "../components/ui.js";

export function Accueil(props: { me: Me; onboarding: OnboardingState | null; actionsToApprove: number; budget?: AiBudgetDto | null; onDismissBudget?: () => void; onActions: () => void; onConfirmTaxes: () => void; onSignature: () => void; onTeam: () => void; onCatalog?: () => void; onQuotes?: () => void; onInvoices?: () => void; onLogout: () => void }) {
  const o = props.onboarding;
  // Une seule carte calme (ambre) quand les taux restent à confirmer ou ont changé depuis la confirmation.
  const taxesToCheck = o !== null && (o.taxes === null || o.taxesStale || o.taxesIncomplete);
  const taxesTitle = o?.taxesStale ? "Vos taux ont changé, vérifiez-les" : o?.taxesIncomplete ? "Complétez vos taux" : "Confirmer vos taux";
  const taxesText = o?.taxesIncomplete && !o.taxesStale ? "Dites-nous à quel rythme vous déclarez à l'URSSAF : vos chiffres en ont besoin." : "Vos devis et vos cotisations ont besoin de taux confirmés par vous.";
  const taxesButton = o?.taxesStale ? "Vérifier mes taux" : o?.taxesIncomplete ? "Compléter mes taux" : "Confirmer mes taux";
  const signatureMissing = o !== null && o.signature === null;
  const cards: ReactNode[] = [];
  if (props.actionsToApprove > 0)
    cards.push(
      <Card key="actions" className="border-status-pending/40">
        <p className="text-base font-semibold text-status-pending">
          {props.actionsToApprove === 1 ? "1 action à valider" : `${props.actionsToApprove} actions à valider`}
        </p>
        <p className="text-base text-text-body">Rien ne part sans votre accord.</p>
        <SecondaryButton onClick={props.onActions}>Voir</SecondaryButton>
      </Card>,
    );
  if (taxesToCheck)
    cards.push(
      <Card key="taxes" className="border-status-pending/40">
        <p className="text-base font-semibold text-status-pending">{taxesTitle}</p>
        <p className="text-base text-text-body">{taxesText}</p>
        <SecondaryButton onClick={props.onConfirmTaxes}>{taxesButton}</SecondaryButton>
      </Card>,
    );
  if (props.budget && props.budget.state !== "NORMAL") cards.push(<BudgetCard key="budget" budget={props.budget} onDismiss={() => props.onDismissBudget?.()} />);
  if (signatureMissing)
    cards.push(
      <Card key="signature" className="border-status-pending/40">
        <p className="text-base font-semibold text-status-pending">Enregistrer votre signature</p>
        <p className="text-base text-text-body">Vous pourrez signer vos devis en un clic.</p>
        <SecondaryButton onClick={props.onSignature}>Enregistrer</SecondaryButton>
      </Card>,
    );
  return (
    <Screen title={`Bonjour ${props.me.user.displayName}`}>
      <p className="text-base text-text-muted">{props.me.organization.name}</p>
      {/* 3 cartes au maximum, par priorité : actions à valider, taux, budget de l'assistant (T1.3), signature. */}
      {cards.slice(0, 3)}
      {props.me.role === "ADMIN" && (
        <PrimaryButton type="button" onClick={props.onTeam}>
          Mon équipe
        </PrimaryButton>
      )}
      {props.me.role === "ADMIN" && props.onQuotes && <SecondaryButton onClick={props.onQuotes}>Mes devis</SecondaryButton>}
      {props.me.role === "ADMIN" && props.onInvoices && <SecondaryButton onClick={props.onInvoices}>Mes factures</SecondaryButton>}
      {props.me.role === "ADMIN" && props.onCatalog && <SecondaryButton onClick={props.onCatalog}>Mon catalogue</SecondaryButton>}
      <SecondaryButton onClick={props.onLogout}>Me déconnecter</SecondaryButton>
    </Screen>
  );
}
