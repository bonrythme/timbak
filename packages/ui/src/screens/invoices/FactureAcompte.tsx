import { depositAmountCents, formatCents, parseEuros, percentLabel, type DepositMode, type InvoiceDetailDto } from "@timbak/shared";
import { useState, type FormEvent, type ReactNode } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { Input } from "../../components/shadcn/input.js";
import { Label } from "../../components/shadcn/label.js";
import { BottomActions, Message, Question, StepScreen } from "../onboarding/common.js";

/** Valeur affichée dans le champ : points de base → « 40 » ou « 33,5 » ; centimes → « 136,08 ». */
const hundredths = (v: number) => (v % 100 === 0 ? String(v / 100) : (v / 100).toFixed(2).replace(/0$/, "").replace(".", ","));

/**
 * Brouillon de facture d'acompte (T2.3 étape 2, conception §5). On choisit seulement combien demander : l'acompte prévu
 * au devis, un pourcentage ou un montant TTC. Les lignes (une par taux) et la TVA sont calculées par le serveur et
 * montrées à l'aperçu. Un seul bouton principal : « Voir et émettre ».
 */
export function FactureAcompte(props: { api: ApiClient; invoice: InvoiceDetailDto; onPreview: (id: string) => void; onDiscarded: () => void; onBack: () => void }) {
  const i = props.invoice;
  const d = i.deposit!;
  const planned = d.quoteDepositBp !== null;
  const [mode, setMode] = useState<DepositMode>(d.mode);
  const [percent, setPercent] = useState(d.mode === "POURCENTAGE" && d.value !== null ? hundredths(d.value) : "");
  const [amount, setAmount] = useState(d.mode === "MONTANT" && d.value !== null ? hundredths(d.value) : "");
  const [operationDate, setOperationDate] = useState(i.operationDate ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  // Montant TTC calculé par la logique partagée, pour le montrer avant l'aperçu (le serveur le recalcule à l'émission).
  const value = mode === "POURCENTAGE" ? parseEuros(percent) : mode === "MONTANT" ? parseEuros(amount) : null;
  const shown =
    mode === "DEVIS"
      ? d.mode === "DEVIS"
        ? i.totalTtcCents
        : null
      : value !== null && value > 0 && (mode === "MONTANT" || value <= 10_000)
        ? depositAmountCents(mode, value, { totalTtcCents: d.quoteTotalTtcCents, depositCents: null })
        : null;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (mode === "POURCENTAGE" && (value === null || value <= 0 || value > 10_000)) return setError("Indiquez un pourcentage entre 0 et 100.");
    if (mode === "MONTANT" && (value === null || value <= 0)) return setError("Indiquez un montant en euros, par exemple 150 ou 150,50.");
    if (!operationDate) return setError("Indiquez la date de l'acompte.");
    setBusy(true);
    try {
      await props.api.saveDeposit(i.id, { mode, value: mode === "DEVIS" ? null : value, operationDate, paymentDays: i.paymentDays, note: i.note });
      props.onPreview(i.id);
    } catch (err) {
      setError(errorMessage(err, "facture"));
      setBusy(false);
    }
  }

  async function discard() {
    setBusy(true);
    setError(null);
    try {
      await props.api.discardInvoice(i.id);
      props.onDiscarded();
    } catch (err) {
      setError(errorMessage(err, "facture"));
      setBusy(false);
    }
  }

  const option = (m: DepositMode, text: string, field?: ReactNode) => (
    <div className="flex flex-col gap-2 rounded-[16px] border border-[var(--border-card)] bg-chrome-surface px-4 py-3">
      <label className="flex min-h-12 items-center gap-3 text-base text-text-primary">
        <input type="radio" name="deposit-mode" value={m} checked={mode === m} onChange={() => setMode(m)} className="size-5" />
        {text}
      </label>
      {mode === m && field}
    </div>
  );

  return (
    <StepScreen step={null} title={`Acompte sur le devis ${i.quote?.number ?? ""}`}>
      <div className="flex flex-col gap-1">
        <p className="text-base font-semibold text-text-primary">{i.client?.name ?? ""}</p>
        <p className="amount text-base text-text-body">
          Total du devis : {formatCents(d.quoteTotalTtcCents)} TTC · Déjà demandé : {formatCents(d.alreadyRequestedCents)}
        </p>
        <p className="amount text-base text-text-muted">Reste à demander : {formatCents(d.remainingCents)}</p>
      </div>
      {error && <Message tone="warning">{error}</Message>}
      <form id="facture-acompte" onSubmit={(e) => void submit(e)} className="flex flex-col gap-4">
        <fieldset className="flex flex-col gap-2 border-0 p-0">
          <legend className="pb-2">
            <Question>Combien demandez-vous ?</Question>
          </legend>
          {planned && option("DEVIS", `L'acompte prévu au devis : ${percentLabel(d.quoteDepositBp!)}`)}
          {option(
            "POURCENTAGE",
            planned ? "Un autre pourcentage" : "Un pourcentage du devis",
            <Label className="flex flex-col gap-2">
              Pourcentage
              <Input inputMode="decimal" className="amount" value={percent} placeholder="30" onChange={(e) => setPercent(e.target.value)} />
            </Label>,
          )}
          {option(
            "MONTANT",
            "Un montant",
            <Label className="flex flex-col gap-2">
              Montant TTC en euros
              <Input inputMode="decimal" className="amount" value={amount} placeholder="150,00" onChange={(e) => setAmount(e.target.value)} />
            </Label>,
          )}
        </fieldset>
        {shown !== null && (
          <p className={`amount text-base font-semibold ${shown > d.remainingCents ? "text-status-pending" : "text-text-primary"}`}>
            Acompte demandé : {formatCents(shown)} TTC{shown > d.remainingCents ? " — plus que ce qui reste à demander" : ""}
          </p>
        )}
        <Label className="flex flex-col gap-2">
          Date de l'acompte
          <Input type="date" className="amount" value={operationDate} onChange={(e) => setOperationDate(e.target.value)} />
        </Label>
      </form>
      {confirmDiscard && (
        <section aria-label="Confirmation" className="flex flex-col gap-2 rounded-[16px] border border-status-pending/40 p-4">
          <p className="text-base text-text-body">Supprimer ce brouillon d'acompte ? Il n'a pas de numéro : rien d'autre ne change.</p>
          <Button variant="secondary" disabled={busy} onClick={() => void discard()}>
            Oui, supprimer
          </Button>
          <Button variant="link" onClick={() => setConfirmDiscard(false)}>
            Non
          </Button>
        </section>
      )}
      <BottomActions>
        <Button type="submit" form="facture-acompte" disabled={busy}>
          Voir et émettre
        </Button>
        <Button variant="link" disabled={busy} onClick={() => setConfirmDiscard(true)}>
          Supprimer ce brouillon
        </Button>
        <Button variant="secondary" onClick={props.onBack}>
          Retour à mes factures
        </Button>
      </BottomActions>
    </StepScreen>
  );
}
