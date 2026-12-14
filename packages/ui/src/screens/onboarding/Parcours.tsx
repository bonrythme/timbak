import { isCorsica, suggestTerritory, suggestTradePack, type OnboardingState } from "@timbak/shared";
import { useEffect, useState } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { EtapeComptable } from "./EtapeComptable.js";
import { EtapeEntreprise } from "./EtapeEntreprise.js";
import { EtapeMemoire } from "./EtapeMemoire.js";
import { EtapeMetier } from "./EtapeMetier.js";
import { EtapeSignature } from "./EtapeSignature.js";
import { EtapeTaux } from "./EtapeTaux.js";
import { BottomActions, Message, StepScreen } from "./common.js";

/**
 * Parcours d'inscription du dirigeant (T1.1). L'état vient du serveur : il reprend à la bonne étape,
 * sur ordinateur comme sur mobile. `only` rouvre seulement l'écran des taux, de la signature (depuis l'accueil) ou de l'entreprise (depuis une facture).
 */
export function Parcours(props: { api: ApiClient; only?: "TAXES" | "SIGNATURE" | "IDENTITY"; onDone: () => void }) {
  const [state, setState] = useState<OnboardingState | null>(null);
  const [activityStart, setActivityStart] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function reload() {
    setError(null);
    try {
      const s = await props.api.onboarding();
      if (s.completed && props.only === undefined) return props.onDone();
      setState(s);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  useEffect(() => {
    void reload();
  }, []);

  if (error) {
    return (
      <StepScreen step={null} title="Votre installation">
        <Message tone="warning">{error}</Message>
        <BottomActions>
          <Button onClick={() => void reload()}>Réessayer</Button>
        </BottomActions>
      </StepScreen>
    );
  }
  if (!state) return <main className="min-h-screen" aria-busy="true" />;

  const postalCode = state.identity?.postalCode ?? null;
  const taxDefaults = {
    territory: postalCode ? suggestTerritory(postalCode) : null,
    activityStart,
    isCorsica: postalCode ? isCorsica(postalCode) : false,
  };

  if (props.only === "IDENTITY") return <EtapeEntreprise api={props.api} onDone={() => props.onDone()} />;
  if (props.only === "SIGNATURE") return <EtapeSignature api={props.api} step={null} onDone={props.onDone} />;
  if (props.only === "TAXES") {
    return <EtapeTaux api={props.api} step={null} defaults={taxDefaults} previous={state.taxes?.answers ?? null} onDone={props.onDone} />;
  }

  const next = () => void reload();
  switch (state.nextStep) {
    case "IDENTITY":
      return (
        <EtapeEntreprise
          api={props.api}
          onDone={(s) => {
            setActivityStart(s.activityStart);
            next();
          }}
        />
      );
    case "TRADE_PACK": {
      const i = state.identity;
      const suggested = i?.nafCode && i.nafNomenclature ? suggestTradePack(i.nafNomenclature, i.nafCode) : null;
      return <EtapeMetier api={props.api} suggested={suggested} onDone={next} />;
    }
    case "TAXES":
      return <EtapeTaux api={props.api} step={3} defaults={taxDefaults} previous={null} onDone={next} />;
    case "ACCOUNTANT":
      return <EtapeComptable api={props.api} onDone={next} />;
    case "MEMORY":
      return <EtapeMemoire api={props.api} onDone={next} memoryImport={state.memoryImport} />;
    case "SIGNATURE":
      return <EtapeSignature api={props.api} step={6} onDone={next} />;
    case null:
      return null;
  }
}
