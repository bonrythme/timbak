import { formatBasisPoints, QUOTE_LIMITS, type QuoteSettings } from "@timbak/shared";
import { useEffect, useState, type FormEvent } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { CheckboxOption } from "../../components/shadcn/checkbox.js";
import { Input } from "../../components/shadcn/input.js";
import { Label } from "../../components/shadcn/label.js";
import { BottomActions, Message, Question, StepScreen } from "../onboarding/common.js";
import { DEPOSIT_CHOICES } from "./quote-label.js";

const selectClass = "min-h-12 w-full rounded-[16px] border border-[var(--border-card)] bg-chrome-surface px-4 text-base text-text-primary";
const areaClass = "min-h-24 w-full rounded-[16px] border border-[var(--border-card)] bg-chrome-surface p-4 text-base text-text-primary outline-none focus:border-accent-primary";

/** Réglages des devis (T2.2) : valeurs par défaut des nouveaux devis et mentions. Un seul bouton principal. */
export function ReglagesDevis(props: { api: ApiClient; onSaved: () => void; onBack: () => void }) {
  const [s, setS] = useState<QuoteSettings | null>(null);
  const [validity, setValidity] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    props.api.quoteSettings().then(
      (v) => {
        setS(v);
        setValidity(String(v.validityDays));
      },
      (e) => setError(errorMessage(e)),
    );
  }, [props.api]);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!s) return;
    const days = /^\d{1,3}$/.test(validity) ? Number(validity) : NaN;
    if (!(days >= QUOTE_LIMITS.minValidityDays && days <= QUOTE_LIMITS.maxValidityDays)) return setError("La validité va de 1 à 365 jours.");
    setBusy(true);
    setError(null);
    try {
      await props.api.saveQuoteSettings({ ...s, validityDays: days, paymentTerms: s.paymentTerms.trim() });
      props.onSaved();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  const text = (k: "insurerName" | "insurancePolicy" | "insuranceArea") => ({
    value: s?.[k] ?? "",
    maxLength: 120,
    onChange: (e: { target: { value: string } }) => s && setS({ ...s, [k]: e.target.value || null }),
  });

  return (
    <StepScreen step={null} title="Réglages des devis">
      {error && <Message tone="warning">{error}</Message>}
      {s && (
        <form id="reglages-devis" onSubmit={save} className="flex flex-col gap-5">
          <fieldset disabled={busy} className="flex min-w-0 flex-col gap-5 border-0 p-0">
            <Label className="flex flex-col gap-2">
              Validité d'un devis (jours)
              <Input inputMode="numeric" className="amount" value={validity} onChange={(e) => setValidity(e.target.value)} />
            </Label>
            <Label className="flex flex-col gap-2">
              Acompte demandé
              <select className={selectClass} value={s.depositBp ?? ""} onChange={(e) => setS({ ...s, depositBp: e.target.value ? Number(e.target.value) : null })}>
                {[...new Set<number | null>([...DEPOSIT_CHOICES, s.depositBp])].map((bp) => (
                  <option key={bp ?? "aucun"} value={bp ?? ""}>
                    {bp === null ? "Aucun" : formatBasisPoints(bp)}
                  </option>
                ))}
              </select>
            </Label>
            <Label className="flex flex-col gap-2">
              Conditions de paiement
              <textarea className={areaClass} value={s.paymentTerms} maxLength={300} onChange={(e) => setS({ ...s, paymentTerms: e.target.value })} />
            </Label>
            <CheckboxOption label="Écrire « Devis gratuit » sur mes devis" checked={s.freeQuote} onCheckedChange={(v) => setS({ ...s, freeQuote: v === true })} />
            <Question>Assurance professionnelle (facultatif)</Question>
            <p className="text-base text-text-muted">Affichée sur vos devis si vous la remplissez. Obligatoire pour certains métiers du bâtiment.</p>
            <Label className="flex flex-col gap-2">
              Assureur
              <Input {...text("insurerName")} />
            </Label>
            <Label className="flex flex-col gap-2">
              Numéro de contrat
              <Input {...text("insurancePolicy")} />
            </Label>
            <Label className="flex flex-col gap-2">
              Zone couverte
              <Input {...text("insuranceArea")} placeholder="Par exemple : France métropolitaine" />
            </Label>
          </fieldset>
        </form>
      )}
      <BottomActions>
        <Button type="submit" form="reglages-devis" disabled={busy || !s}>
          Enregistrer
        </Button>
        <Button variant="secondary" onClick={props.onBack}>
          Retour
        </Button>
      </BottomActions>
    </StepScreen>
  );
}
