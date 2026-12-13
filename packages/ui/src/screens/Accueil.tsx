import type { Me, OnboardingState } from "@timbak/shared";
import { Card } from "../components/shadcn/card.js";
import { PrimaryButton, Screen, SecondaryButton } from "../components/ui.js";

export function Accueil(props: { me: Me; onboarding: OnboardingState | null; onConfirmTaxes: () => void; onSignature: () => void; onTeam: () => void; onLogout: () => void }) {
  const o = props.onboarding;
  // Une seule carte calme (ambre) quand les taux restent à confirmer ou ont changé depuis la confirmation.
  const taxesToCheck = o !== null && (o.taxes === null || o.taxesStale);
  const signatureMissing = o !== null && o.signature === null;
  return (
    <Screen title={`Bonjour ${props.me.user.displayName}`}>
      <p className="text-base text-text-muted">{props.me.organization.name}</p>
      {taxesToCheck && (
        <Card className="border-status-pending/40">
          <p className="text-base font-semibold text-status-pending">{o.taxesStale ? "Vos taux ont changé, vérifiez-les" : "Confirmer vos taux"}</p>
          <p className="text-base text-text-body">Vos devis et vos cotisations ont besoin de taux confirmés par vous.</p>
          <SecondaryButton onClick={props.onConfirmTaxes}>{o.taxesStale ? "Vérifier mes taux" : "Confirmer mes taux"}</SecondaryButton>
        </Card>
      )}
      {signatureMissing && (
        <Card className="border-status-pending/40">
          <p className="text-base font-semibold text-status-pending">Enregistrer votre signature</p>
          <p className="text-base text-text-body">Vous pourrez signer vos devis en un clic.</p>
          <SecondaryButton onClick={props.onSignature}>Enregistrer</SecondaryButton>
        </Card>
      )}
      {props.me.role === "ADMIN" && (
        <PrimaryButton type="button" onClick={props.onTeam}>
          Mon équipe
        </PrimaryButton>
      )}
      <SecondaryButton onClick={props.onLogout}>Me déconnecter</SecondaryButton>
    </Screen>
  );
}
