import { useState, type FormEvent } from "react";
import { errorMessage, type ApiClient } from "../api/client.js";
import { Field, LinkButton, Notice, PrimaryButton, Screen } from "../components/ui.js";

export function Inscription(props: { api: ApiClient; onCodeSent: (email: string) => void; onLogin: () => void }) {
  const [organizationName, setOrganizationName] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await props.api.signup(organizationName, displayName, email);
      props.onCodeSent(email);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen title="Créer mon compte">
      <form className="flex flex-col gap-4" onSubmit={submit}>
        <Field label="Nom de votre entreprise" autoComplete="organization" value={organizationName} onChange={setOrganizationName} />
        <Field label="Votre prénom" autoComplete="given-name" value={displayName} onChange={setDisplayName} />
        <Field label="Votre email" type="email" inputMode="email" autoComplete="email" value={email} onChange={setEmail} />
        {error && <Notice tone="warning">{error}</Notice>}
        <PrimaryButton disabled={busy}>Créer mon compte</PrimaryButton>
      </form>
      <LinkButton onClick={props.onLogin}>J'ai déjà un compte</LinkButton>
    </Screen>
  );
}
