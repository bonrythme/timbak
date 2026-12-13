import { TRADE_PACK_LABELS, TRADE_PACKS, type TradePack } from "@timbak/shared";
import { useState } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { RadioGroup, RadioOption } from "../../components/shadcn/radio-group.js";
import { BottomActions, Message, Question, StepScreen } from "./common.js";

/** Étape 2 : le métier (vocabulaire des missions), suggéré d'après le code d'activité, confirmé par le dirigeant. */
export function EtapeMetier(props: { api: ApiClient; suggested: TradePack | null; onDone: () => void }) {
  const [pack, setPack] = useState<string>(props.suggested ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save() {
    if (!pack) return setError("Choisissez comment s'appellent vos travaux.");
    setBusy(true);
    try {
      await props.api.saveTradePack(pack as TradePack);
      props.onDone();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <StepScreen step={2} title="Votre métier">
      {props.suggested && (
        <p className="text-base text-text-body">
          D'après votre activité, vos travaux s'appellent des <strong className="text-text-primary">{TRADE_PACK_LABELS[props.suggested].plural}</strong>. Vous
          pouvez changer.
        </p>
      )}
      <Question>Comment appelez-vous vos travaux ?</Question>
      <RadioGroup value={pack} onValueChange={setPack} aria-label="Comment appelez-vous vos travaux ?">
        {TRADE_PACKS.map((p) => (
          <RadioOption key={p} value={p} label={TRADE_PACK_LABELS[p].plural} />
        ))}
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
