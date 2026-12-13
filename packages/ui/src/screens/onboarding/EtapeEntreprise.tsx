import { LEGAL_FORMS, legalFormLabel, normalizeSiret, type CompanyIdentity, type LookupResponse, type PartialIdentity } from "@timbak/shared";
import { useState, type FormEvent } from "react";
import { ApiError, errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { Card } from "../../components/shadcn/card.js";
import { Input } from "../../components/shadcn/input.js";
import { Label } from "../../components/shadcn/label.js";
import { RadioGroup, RadioOption } from "../../components/shadcn/radio-group.js";
import { BottomActions, Message, Question, StepScreen } from "./common.js";

export interface IdentitySuggestions {
  activityStart: string | null;
}

type Phase = { name: "siret" } | { name: "carte"; found: LookupResponse } | { name: "formulaire"; prefill: PartialIdentity; reason: LookupResponse["status"] | "SANS_SIRET" | "CORRECTION" };

const REASON_TEXT: Partial<Record<LookupResponse["status"], string>> = {
  MASKED: "Nous n'avons pas pu tout retrouver. Complétez ces informations.",
  UNAVAILABLE: "Nous n'avons pas pu tout retrouver. Complétez ces informations.",
  CLOSED: "Cet établissement est indiqué comme fermé. Vérifiez votre numéro, ou complétez vos informations.",
  NOT_FOUND: "Aucune entreprise ne correspond à ce numéro. Vérifiez-le, ou complétez vos informations.",
};

/** Étape 1 : SIRET → annuaire officiel des entreprises, ou saisie manuelle. */
export function EtapeEntreprise(props: { api: ApiClient; onDone: (s: IdentitySuggestions) => void }) {
  const [phase, setPhase] = useState<Phase>({ name: "siret" });
  const [siret, setSiret] = useState("");
  const [activityStart, setActivityStart] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function search(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const s = normalizeSiret(siret);
    if (!s) return setError("Ce numéro ne semble pas juste. Un SIRET compte 14 chiffres.");
    setBusy(true);
    try {
      const found = await props.api.lookup(s);
      setActivityStart(found.suggestedActivityStart);
      if (found.status === "FOUND" && found.identity) setPhase({ name: "carte", found });
      else setPhase({ name: "formulaire", prefill: found.identity ?? { siret: s }, reason: found.status });
    } catch (err) {
      // Trop de recherches d'affilée : on ne bloque pas, le dirigeant complète lui-même.
      if (err instanceof ApiError && err.status === 429) setPhase({ name: "formulaire", prefill: { siret: s }, reason: "UNAVAILABLE" });
      else setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function save(identity: CompanyIdentity) {
    setBusy(true);
    setError(null);
    try {
      await props.api.saveIdentity(identity);
      props.onDone({ activityStart });
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  if (phase.name === "carte") {
    const i = phase.found.identity!;
    const confirmed: CompanyIdentity = {
      siret: i.siret ?? null,
      legalName: i.legalName!,
      addressLine1: i.addressLine1!,
      addressLine2: i.addressLine2 ?? null,
      postalCode: i.postalCode!,
      city: i.city!,
      legalFormCode: i.legalFormCode!,
      nafCode: i.nafCode ?? null,
      nafNomenclature: i.nafNomenclature ?? null,
      source: "SIRENE",
    };
    return (
      <StepScreen step={1} title="Votre entreprise">
        <Card>
          <p className="text-xl font-semibold text-text-primary">{confirmed.legalName}</p>
          <p className="text-base text-text-body">{confirmed.addressLine1}</p>
          {confirmed.addressLine2 && <p className="text-base text-text-body">{confirmed.addressLine2}</p>}
          <p className="text-base text-text-body">
            {confirmed.postalCode} {confirmed.city}
          </p>
          <p className="text-base text-text-muted">{legalFormLabel(confirmed.legalFormCode)}</p>
          <p className="amount text-base text-text-muted">SIRET {confirmed.siret}</p>
        </Card>
        {error && <Message tone="warning">{error}</Message>}
        <BottomActions>
          <Button disabled={busy} onClick={() => void save(confirmed)}>
            C'est bien mon entreprise
          </Button>
          <Button variant="link" onClick={() => setPhase({ name: "formulaire", prefill: i, reason: "CORRECTION" })}>
            Corriger
          </Button>
        </BottomActions>
      </StepScreen>
    );
  }

  if (phase.name === "formulaire") {
    return <SaisieManuelle prefill={phase.prefill} reason={phase.reason} busy={busy} error={error} onSave={(i) => void save(i)} onBack={() => setPhase({ name: "siret" })} />;
  }

  return (
    <StepScreen step={1} title="Votre entreprise">
      <form className="flex flex-1 flex-col gap-4" onSubmit={search}>
        <Label className="flex flex-col gap-2">
          Numéro SIRET (14 chiffres)
          <Input inputMode="numeric" autoComplete="off" value={siret} onChange={(e) => setSiret(e.target.value)} className="amount" />
        </Label>
        <p className="text-base text-text-muted">Nous retrouvons votre entreprise dans l'annuaire officiel des entreprises.</p>
        {error && <Message tone="warning">{error}</Message>}
        <BottomActions>
          <Button type="submit" disabled={busy}>
            Rechercher
          </Button>
          <Button variant="link" onClick={() => setPhase({ name: "formulaire", prefill: {}, reason: "SANS_SIRET" })}>
            Je n'ai pas encore de SIRET
          </Button>
        </BottomActions>
      </form>
    </StepScreen>
  );
}

function SaisieManuelle(props: {
  prefill: PartialIdentity;
  reason: LookupResponse["status"] | "SANS_SIRET" | "CORRECTION";
  busy: boolean;
  error: string | null;
  onSave: (i: CompanyIdentity) => void;
  onBack: () => void;
}) {
  const p = props.prefill;
  const [legalName, setLegalName] = useState(p.legalName ?? "");
  const [line1, setLine1] = useState(p.addressLine1 ?? "");
  const [line2, setLine2] = useState(p.addressLine2 ?? "");
  const [postalCode, setPostalCode] = useState(p.postalCode ?? "");
  const [city, setCity] = useState(p.city ?? "");
  const known = LEGAL_FORMS.some((f) => f.code === p.legalFormCode);
  const [legalFormCode, setLegalFormCode] = useState(p.legalFormCode ? (known ? p.legalFormCode : "0000") : "");
  const [localError, setLocalError] = useState<string | null>(null);
  const reasonText = props.reason === "SANS_SIRET" || props.reason === "CORRECTION" ? null : REASON_TEXT[props.reason];

  function submit(e: FormEvent) {
    e.preventDefault();
    setLocalError(null);
    if (!legalName.trim() || !line1.trim() || !city.trim()) return setLocalError("Complétez le nom, l'adresse et la ville.");
    if (!/^\d{5}$/.test(postalCode.trim())) return setLocalError("Le code postal compte 5 chiffres.");
    if (!legalFormCode) return setLocalError("Choisissez la forme de votre entreprise.");
    // Code d'activité gardé seulement s'il vient de l'annuaire et que rien d'autre n'a été corrigé à la main.
    props.onSave({
      siret: props.reason === "SANS_SIRET" ? null : (p.siret ?? null),
      legalName: legalName.trim(),
      addressLine1: line1.trim(),
      addressLine2: line2.trim() || null,
      postalCode: postalCode.trim(),
      city: city.trim(),
      legalFormCode: legalFormCode === "0000" && p.legalFormCode && !known ? p.legalFormCode : legalFormCode,
      nafCode: p.nafCode ?? null,
      nafNomenclature: p.nafCode ? (p.nafNomenclature ?? null) : null,
      source: props.reason === "CORRECTION" && p.legalName ? "SIRENE" : "MANUAL",
    });
  }

  return (
    <StepScreen step={1} title="Votre entreprise">
      <form className="flex flex-1 flex-col gap-4" onSubmit={submit}>
        {reasonText && <Message tone="pending">{reasonText}</Message>}
        <Label className="flex flex-col gap-2">
          Nom de l'entreprise
          <Input autoComplete="organization" value={legalName} onChange={(e) => setLegalName(e.target.value)} maxLength={200} />
        </Label>
        <Label className="flex flex-col gap-2">
          Adresse
          <Input autoComplete="address-line1" value={line1} onChange={(e) => setLine1(e.target.value)} maxLength={200} />
        </Label>
        <Label className="flex flex-col gap-2">
          Complément d'adresse (facultatif)
          <Input autoComplete="address-line2" value={line2} onChange={(e) => setLine2(e.target.value)} maxLength={200} />
        </Label>
        <div className="flex gap-3">
          <Label className="flex w-32 flex-col gap-2">
            Code postal
            <Input inputMode="numeric" autoComplete="postal-code" value={postalCode} onChange={(e) => setPostalCode(e.target.value)} maxLength={5} className="amount" />
          </Label>
          <Label className="flex flex-1 flex-col gap-2">
            Ville
            <Input autoComplete="address-level2" value={city} onChange={(e) => setCity(e.target.value)} maxLength={100} />
          </Label>
        </div>
        <Question>Forme de l'entreprise</Question>
        <RadioGroup value={legalFormCode} onValueChange={setLegalFormCode} aria-label="Forme de l'entreprise">
          {LEGAL_FORMS.map((f) => (
            <RadioOption key={f.code} value={f.code} label={f.label} />
          ))}
        </RadioGroup>
        {(localError ?? props.error) && <Message tone="warning">{localError ?? props.error}</Message>}
        <BottomActions>
          <Button type="submit" disabled={props.busy}>
            Continuer
          </Button>
          <Button variant="link" onClick={props.onBack}>
            Revenir au numéro SIRET
          </Button>
        </BottomActions>
      </form>
    </StepScreen>
  );
}
