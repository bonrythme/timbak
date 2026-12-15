import { PrimaryButton, Screen, SecondaryButton } from "../components/ui.js";

/** T3.2 (§ 4.2) : des envois ou des brouillons ne sont pas partis ; se déconnecter les efface de l'appareil. */
export function ConfirmerDeconnexion(props: { pending: number; onStay: () => void; onLogout: () => void }) {
  const what = props.pending === 1 ? "1 envoi pas encore parti" : `${props.pending} envois pas encore partis`;
  return (
    <Screen title="Me déconnecter ?">
      <p className="text-base text-text-body">{what}. Si vous vous déconnectez, ils seront perdus.</p>
      <PrimaryButton type="button" onClick={props.onStay}>
        Rester
      </PrimaryButton>
      <SecondaryButton onClick={props.onLogout}>Me déconnecter quand même</SecondaryButton>
    </Screen>
  );
}
