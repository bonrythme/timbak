import { useState, type FormEvent } from "react";
import { errorMessage, type ApiClient } from "../api/client.js";
import { Field, LinkButton, Notice, PrimaryButton, Screen } from "../components/ui.js";

export const CODE_SENT = "Si un compte existe pour cet email, un code vient d'être envoyé.";

export function Connexion(props: {
  api: ApiClient;
  initialEmail?: string;
  codeAlreadySent?: boolean;
  onConnected: () => void;
  onSignup: () => void;
  onAccessCode: () => void;
}) {
  const [email, setEmail] = useState(props.initialEmail ?? "");
  const [code, setCode] = useState("");
  const [step, setStep] = useState<"email" | "code">(props.codeAlreadySent ? "code" : "email");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (step === "email") {
        await props.api.requestCode(email);
        setStep("code");
      } else {
        await props.api.verifyCode(email, code);
        props.onConnected();
      }
    } catch (err) {
      setError(errorMessage(err, "connexion"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen title="Me connecter">
      <form className="flex flex-col gap-4" onSubmit={submit}>
        <Field label="Votre email" type="email" inputMode="email" autoComplete="email" value={email} onChange={setEmail} />
        {step === "code" && (
          <>
            <Notice tone="info">{CODE_SENT}</Notice>
            <Field label="Code reçu par email" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={setCode} />
          </>
        )}
        {error && <Notice tone="warning">{error}</Notice>}
        <PrimaryButton disabled={busy}>{step === "email" ? "Recevoir mon code" : "Me connecter"}</PrimaryButton>
      </form>
      {step === "code" && <LinkButton onClick={() => setStep("email")}>Recevoir un nouveau code</LinkButton>}
      <LinkButton onClick={props.onSignup}>Créer mon compte</LinkButton>
      <LinkButton onClick={props.onAccessCode}>Je suis salarié : j'ai un code d'accès</LinkButton>
    </Screen>
  );
}
