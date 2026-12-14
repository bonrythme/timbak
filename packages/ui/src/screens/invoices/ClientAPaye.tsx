import { formatCents, INVOICE_LIMITS, parseEuros, PAYMENT_METHODS, type InvoiceDetailDto, type PaymentMethod, type PaymentRequest } from "@timbak/shared";
import { useState, type FormEvent } from "react";
import { Button } from "../../components/shadcn/button.js";
import { Input } from "../../components/shadcn/input.js";
import { Label } from "../../components/shadcn/label.js";
import { priceInput } from "../catalog/stock-label.js";
import { BottomActions, Message, StepScreen } from "../onboarding/common.js";
import { PAYMENT_METHOD_LABELS } from "./invoice-label.js";

const selectClass = "min-h-12 w-full rounded-[16px] border border-[var(--border-card)] bg-chrome-surface px-4 text-base text-text-primary";

/** Jour de l'appareil, « 2026-12-14 » (proposé par défaut, modifiable). */
function deviceToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * « Le client a payé » (T2.3) : date, moyen, montant (le reste à payer, modifiable : un paiement partiel est permis).
 * Bandeau [Annuler] de 5 s avant l'enregistrement. Jamais proposé par l'assistant (niveau 3).
 */
export function ClientAPaye(props: { invoice: InvoiceDetailDto; onSchedule: (req: PaymentRequest) => void; onBack: () => void }) {
  const [paidOn, setPaidOn] = useState(deviceToday());
  const [method, setMethod] = useState<PaymentMethod>("VIREMENT");
  const [amount, setAmount] = useState(priceInput(props.invoice.balanceCents));
  const [error, setError] = useState<string | null>(null);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(paidOn)) return setError("Indiquez la date du paiement.");
    const cents = parseEuros(amount);
    if (cents === null || cents <= 0) return setError("Écrivez le montant reçu en euros, par exemple 120 ou 89,90.");
    if (cents > INVOICE_LIMITS.maxPaymentCents) return setError("Ce montant est trop grand.");
    props.onSchedule({ paidOn, method, amountCents: cents });
  }

  return (
    <StepScreen step={null} title={`Le client a payé ${props.invoice.number ?? ""}`}>
      <p className="amount text-base text-text-body">Reste à payer : {formatCents(props.invoice.balanceCents)}</p>
      {error && <Message tone="warning">{error}</Message>}
      <form id="client-a-paye" onSubmit={submit} className="flex flex-col gap-4">
        <Label className="flex flex-col gap-2">
          Date du paiement
          <Input type="date" className="amount" value={paidOn} onChange={(e) => setPaidOn(e.target.value)} />
        </Label>
        <Label className="flex flex-col gap-2">
          Moyen de paiement
          <select className={selectClass} value={method} onChange={(e) => setMethod(e.target.value as PaymentMethod)}>
            {PAYMENT_METHODS.map((m) => (
              <option key={m} value={m}>
                {PAYMENT_METHOD_LABELS[m]}
              </option>
            ))}
          </select>
        </Label>
        <Label className="flex flex-col gap-2">
          Montant reçu (€)
          <Input inputMode="decimal" className="amount" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </Label>
      </form>
      <BottomActions>
        <Button type="submit" form="client-a-paye">
          Enregistrer le paiement
        </Button>
        <Button variant="secondary" onClick={props.onBack}>
          Retour à la facture
        </Button>
      </BottomActions>
    </StepScreen>
  );
}
