import { useState, type FormEvent } from "react";
import { errorMessage, type ApiClient } from "../api/client.js";
import { Field, LinkButton, Notice, PrimaryButton, Screen } from "../components/ui.js";

export function CodeAcces(props: { api: ApiClient; onConnected: () => void; onBack: () => void }) {
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await props.api.pair(code);
      props.onConnected();
    } catch (err) {
      setError(errorMessage(err, "acces"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen title="J'ai un code d'accès">
      <Notice tone="info">Votre responsable vous a donné un code de 8 caractères.</Notice>
      <form className="flex flex-col gap-4" onSubmit={submit}>
        <Field label="Code d'accès" autoComplete="one-time-code" value={code} onChange={setCode} />
        {error && <Notice tone="warning">{error}</Notice>}
        <PrimaryButton disabled={busy}>Me connecter</PrimaryButton>
      </form>
      <LinkButton onClick={props.onBack}>Retour</LinkButton>
    </Screen>
  );
}
