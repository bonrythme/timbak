import type { Me } from "@timbak/shared";
import { PrimaryButton, Screen, SecondaryButton } from "../components/ui.js";

export function Accueil(props: { me: Me; onTeam: () => void; onLogout: () => void }) {
  return (
    <Screen title={`Bonjour ${props.me.user.displayName}`}>
      <p className="text-base text-text-muted">{props.me.organization.name}</p>
      {props.me.role === "ADMIN" && (
        <PrimaryButton type="button" onClick={props.onTeam}>
          Mon équipe
        </PrimaryButton>
      )}
      <SecondaryButton onClick={props.onLogout}>Me déconnecter</SecondaryButton>
    </Screen>
  );
}
