import { useState } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { RadioGroup, RadioOption } from "../../components/shadcn/radio-group.js";
import { BottomActions, Message, Question, StepScreen } from "./common.js";

/** Étape 4 : expert-comptable oui / non. */
export function EtapeComptable(props: { api: ApiClient; onDone: () => void }) {
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save() {
    if (!value) return setError("Choisissez une réponse.");
    setBusy(true);
    try {
      await props.api.saveAccountant(value === "OUI");
      props.onDone();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <StepScreen step={4} title="Votre comptable">
      <Question>Avez-vous un expert-comptable ?</Question>
      <RadioGroup value={value} onValueChange={setValue} aria-label="Avez-vous un expert-comptable ?">
        <RadioOption value="OUI" label="Oui" />
        <RadioOption value="NON" label="Non" />
      </RadioGroup>
      {error && <Message tone="warning">{error}</Message>}
      <BottomActions>
        <Button disabled={busy} onClick={() => void save()}>
          Continuer
        </Button>
      </BottomActions>
    </StepScreen>
  );
}
