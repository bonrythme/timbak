import { LINK_MARK, linkMarkCount, type PendingActionDto } from "@timbak/shared";
import { useState, type FormEvent } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { Field, Notice, PrimaryButton, Screen, SecondaryButton } from "../../components/ui.js";

/** « Ajuster » : objet et texte seulement ; le destinataire ne change pas. */
export function AjusterEmail(props: { api: ApiClient; action: PendingActionDto; onSaved: () => void; onCancel: () => void }) {
  const [subject, setSubject] = useState(props.action.payload.subject);
  const [text, setText] = useState(props.action.payload.text);
  const [error, setError] = useState<string | null>(null);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (props.action.kind === "DEPOT_EMAIL" && linkMarkCount(text) !== 1) {
      setError(`Gardez ${LINK_MARK} une seule fois dans le texte : il sera remplacé par l'adresse du lien.`);
      return;
    }
    try {
      await props.api.adjustAction(props.action.id, subject, text);
      props.onSaved();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <Screen title="Ajuster le message">
      <p className="break-all text-base text-text-muted">Pour : {props.action.payload.to}</p>
      <form onSubmit={(e) => void save(e)} className="flex flex-col gap-4">
        <Field label="Objet" value={subject} onChange={setSubject} />
        <label className="flex flex-col gap-2 text-base text-text-body">
          Texte
          <textarea
            required
            rows={10}
            value={text}
            onChange={(e) => setText(e.target.value)}
            className="rounded-[16px] border border-[var(--border-card)] bg-chrome-surface p-4 text-base text-text-primary outline-none focus:border-accent-primary"
          />
        </label>
        {props.action.kind === "DEPOT_EMAIL" && <p className="text-base text-text-muted">{LINK_MARK} sera remplacé par l'adresse du lien au moment de l'envoi.</p>}
        {error && <Notice tone="warning">{error}</Notice>}
        <PrimaryButton>Enregistrer</PrimaryButton>
      </form>
      <SecondaryButton onClick={props.onCancel}>Retour</SecondaryButton>
    </Screen>
  );
}
