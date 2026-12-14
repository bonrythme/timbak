import {
  formatBasisPoints,
  formatIsoDate,
  type CannotConfirmReason,
  type ConfirmedRate,
  type TaxAnswers,
} from "@timbak/shared";
import { useState } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { Card } from "../../components/shadcn/card.js";
import { Input } from "../../components/shadcn/input.js";
import { Label } from "../../components/shadcn/label.js";
import { RadioGroup, RadioOption } from "../../components/shadcn/radio-group.js";
import { BottomActions, Message, Question, StepScreen } from "./common.js";

const TAX_TITLES: Record<ConfirmedRate["tax"], string> = {
  URSSAF_MICRO: "Cotisations sociales",
  CFP_MICRO: "Formation professionnelle",
  VL_MICRO: "Impôt sur le revenu payé avec les cotisations",
  TVA: "TVA",
};
const TAX_BASE: Record<ConfirmedRate["tax"], string> = {
  URSSAF_MICRO: "de votre chiffre d'affaires",
  CFP_MICRO: "de votre chiffre d'affaires",
  VL_MICRO: "de votre chiffre d'affaires",
  TVA: "",
};
const REASONS: Record<CannotConfirmReason, string> = {
  VAT_UNKNOWN: "Sans savoir si vous facturez la TVA, nous ne pouvons pas afficher vos taux. Demandez à votre comptable ou à l'URSSAF, puis revenez ici.",
  NO_RATES_FOR_TERRITORY: "Les taux de ce territoire seront bientôt disponibles.",
  ACTIVITY_START_REQUIRED: "Indiquez la date de début de votre activité : à La Réunion, vos cotisations en dépendent.",
};

export interface TaxDefaults {
  territory: TaxAnswers["territory"] | null;
  activityStart: string | null;
  isCorsica: boolean;
}

type YesNo = "" | "OUI" | "NON";
const yn = (v: boolean | null | undefined): YesNo => (v === true ? "OUI" : v === false ? "NON" : "");

/** Étape 3 : quelques questions, puis les taux tirés de la table officielle, confirmés par le dirigeant. */
export function EtapeTaux(props: { api: ApiClient; step: number | null; defaults: TaxDefaults; previous: TaxAnswers | null; onDone: () => void }) {
  const prev = props.previous;
  const [territory, setTerritory] = useState<string>(prev?.territory ?? props.defaults.territory ?? "");
  const [isMicro, setIsMicro] = useState<YesNo>(yn(prev?.isMicro));
  const [microActivity, setMicroActivity] = useState<string>(prev?.microActivity ?? "");
  const [cfpCategory, setCfpCategory] = useState<string>(prev?.cfpCategory ?? "");
  const [vlOption, setVlOption] = useState<YesNo>(yn(prev?.vlOption));
  const [activityStart, setActivityStart] = useState(prev?.activityStart ?? props.defaults.activityStart ?? "");
  const [chargesVat, setChargesVat] = useState<string>(prev?.chargesVat ?? "");
  // T2.4 : 2e activité ("NONE" = une seule activité) et rythme de déclaration URSSAF.
  const [second, setSecond] = useState<string>(prev?.secondMicroActivity ?? (prev?.isMicro && prev.declarationPeriod ? "NONE" : ""));
  const [rhythm, setRhythm] = useState<string>(prev?.declarationPeriod ?? "");
  const [preview, setPreview] = useState<{ answers: TaxAnswers; rates: ConfirmedRate[] } | null>(null);
  const [cannot, setCannot] = useState<CannotConfirmReason | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function answers(): TaxAnswers | null {
    if (!territory || !isMicro || !chargesVat) return null;
    const micro = isMicro === "OUI";
    if (micro && (!microActivity || !cfpCategory || !vlOption || !second || !rhythm)) return null;
    return {
      territory: territory as TaxAnswers["territory"],
      isMicro: micro,
      microActivity: micro ? (microActivity as TaxAnswers["microActivity"]) : null,
      cfpCategory: micro ? (cfpCategory as TaxAnswers["cfpCategory"]) : null,
      vlOption: micro ? vlOption === "OUI" : null,
      activityStart: activityStart || null,
      chargesVat: chargesVat as TaxAnswers["chargesVat"],
      declarationPeriod: micro ? (rhythm as NonNullable<TaxAnswers["declarationPeriod"]>) : null,
      secondMicroActivity: micro && second !== "NONE" ? (second as TaxAnswers["secondMicroActivity"]) : null,
    };
  }

  async function showRates() {
    setError(null);
    setCannot(null);
    const a = answers();
    if (!a) return setError("Répondez à chaque question.");
    setBusy(true);
    try {
      const r = await props.api.previewTaxes(a);
      if (r.status === "OK") setPreview({ answers: a, rates: r.rates });
      else setCannot(r.reason);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      props.onDone();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
      setPreview(null);
    }
  }

  if (preview) {
    return (
      <StepScreen step={props.step} title="Vos taux">
        <p className="text-base text-text-body">Voici les taux qui s'appliquent à vous. Ils viennent des sites officiels.</p>
        {props.defaults.isCorsica && preview.answers.territory === "FR_METRO" && <Message tone="pending">Les taux propres à la Corse ne sont pas encore gérés.</Message>}
        {preview.rates.length === 0 ? (
          <Card>
            <p className="text-base text-text-body">Aucun taux à appliquer pour l'instant : vous ne facturez pas la TVA et vous n'êtes pas micro-entrepreneur.</p>
          </Card>
        ) : (
          <ul className="flex flex-col gap-3" aria-label="Vos taux">
            {preview.rates.map((r) => (
              <li key={`${r.tax}-${r.activityType}-${r.period}`}>
                <Card className="gap-1 p-4">
                  <p className="text-base text-text-primary">
                    {TAX_TITLES[r.tax]} : <span className="amount font-semibold">{formatBasisPoints(r.rateBp)}</span> {TAX_BASE[r.tax]}
                  </p>
                  <p className="text-base text-text-muted">{r.label}</p>
                  <p className="text-base text-text-muted">
                    Vérifié le <span className="amount">{formatIsoDate(r.verifiedOn)}</span> ·{" "}
                    <a className="text-accent-primary underline-offset-4 hover:underline" href={r.sourceUrl} target="_blank" rel="noreferrer noopener">
                      Voir la source officielle
                    </a>
                  </p>
                </Card>
              </li>
            ))}
          </ul>
        )}
        {error && <Message tone="warning">{error}</Message>}
        <BottomActions>
          <Button disabled={busy} onClick={() => void run(() => props.api.confirmTaxes(preview.answers, preview.rates))}>
            Je confirme ces taux
          </Button>
          <Button variant="link" onClick={() => setPreview(null)}>
            Corriger mes réponses
          </Button>
        </BottomActions>
      </StepScreen>
    );
  }

  const domReduced = territory === "REUNION";
  return (
    <StepScreen step={props.step} title="Vos taux">
      <Question>Où exercez-vous ?</Question>
      <RadioGroup value={territory} onValueChange={setTerritory} aria-label="Où exercez-vous ?">
        <RadioOption value="FR_METRO" label="Métropole" />
        <RadioOption value="REUNION" label="La Réunion" />
      </RadioGroup>
      <p className="text-base text-text-muted">Guadeloupe, Martinique, Guyane, Mayotte : bientôt disponible.</p>

      <Question>Êtes-vous micro-entrepreneur ?</Question>
      <RadioGroup value={isMicro} onValueChange={(v) => setIsMicro(v as YesNo)} aria-label="Êtes-vous micro-entrepreneur ?">
        <RadioOption value="OUI" label="Oui" />
        <RadioOption value="NON" label="Non" />
      </RadioGroup>

      {isMicro === "OUI" && (
        <>
          <Question>Quelle est votre activité ?</Question>
          <RadioGroup
            value={microActivity}
            onValueChange={(v) => {
              setMicroActivity(v);
              setSecond("");
            }}
            aria-label="Quelle est votre activité ?"
          >
            <RadioOption value="VENTE" label="Vente de marchandises" />
            <RadioOption value="SERVICES_BIC" label="Prestations de services (artisan, commerçant)" />
            <RadioOption value="LIBERAL_BNC" label="Profession libérale" />
            <RadioOption value="LIBERAL_CIPAV" label="Profession libérale relevant de la Cipav" />
          </RadioGroup>
          {microActivity === "VENTE" && (
            <>
              <Question>Faites-vous aussi des prestations de services ?</Question>
              <RadioGroup value={second} onValueChange={setSecond} aria-label="Faites-vous aussi des prestations de services ?">
                <RadioOption value="NONE" label="Non, seulement de la vente" />
                <RadioOption value="SERVICES_BIC" label="Oui, des prestations (artisan, commerçant)" />
                <RadioOption value="LIBERAL_BNC" label="Oui, en profession libérale" />
                <RadioOption value="LIBERAL_CIPAV" label="Oui, en profession libérale relevant de la Cipav" />
              </RadioGroup>
            </>
          )}
          {microActivity !== "" && microActivity !== "VENTE" && (
            <>
              <Question>Vendez-vous aussi des marchandises ?</Question>
              <RadioGroup value={second} onValueChange={setSecond} aria-label="Vendez-vous aussi des marchandises ?">
                <RadioOption value="VENTE" label="Oui" />
                <RadioOption value="NONE" label="Non" />
              </RadioGroup>
            </>
          )}
          <Question>Vous déclarez votre chiffre d'affaires à l'URSSAF…</Question>
          <RadioGroup value={rhythm} onValueChange={setRhythm} aria-label="Rythme de déclaration">
            <RadioOption value="MENSUELLE" label="Chaque mois" />
            <RadioOption value="TRIMESTRIELLE" label="Chaque trimestre" />
          </RadioGroup>
          <Question>Vous êtes plutôt…</Question>
          <RadioGroup value={cfpCategory} onValueChange={setCfpCategory} aria-label="Vous êtes plutôt…">
            <RadioOption value="ARTISAN" label="Artisan" />
            <RadioOption value="COMMERCANT" label="Commerçant" />
            <RadioOption value="LIBERAL" label="Profession libérale" />
          </RadioGroup>
          <Question>Payez-vous votre impôt sur le revenu en même temps que vos cotisations ?</Question>
          <RadioGroup value={vlOption} onValueChange={(v) => setVlOption(v as YesNo)} aria-label="Impôt payé avec les cotisations">
            <RadioOption value="OUI" label="Oui" />
            <RadioOption value="NON" label="Non" />
          </RadioGroup>
          <Label className="flex flex-col gap-2">
            Date de début d'activité{domReduced ? "" : " (facultatif)"}
            <Input type="date" value={activityStart} onChange={(e) => setActivityStart(e.target.value)} className="amount" />
          </Label>
        </>
      )}

      <Question>Facturez-vous la TVA à vos clients ?</Question>
      <RadioGroup value={chargesVat} onValueChange={setChargesVat} aria-label="Facturez-vous la TVA à vos clients ?">
        <RadioOption value="YES" label="Oui" />
        <RadioOption value="NO" label="Non" />
        <RadioOption value="UNKNOWN" label="Je ne sais pas" />
      </RadioGroup>

      {cannot && <Message tone="pending">{REASONS[cannot]}</Message>}
      {error && <Message tone="warning">{error}</Message>}
      <BottomActions>
        <Button disabled={busy} onClick={() => void showRates()}>
          Voir mes taux
        </Button>
        <Button variant="link" disabled={busy} onClick={() => void run(() => props.api.deferTaxes())}>
          Je confirmerai plus tard
        </Button>
      </BottomActions>
    </StepScreen>
  );
}
