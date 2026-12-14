import { parseEuros, PAYMENT_METHODS, type LineNature, type PaymentMethod, type ReceiptInputDto } from "@timbak/shared";
import { useState, type FormEvent } from "react";
import { Button } from "../../components/shadcn/button.js";
import { Input } from "../../components/shadcn/input.js";
import { Label } from "../../components/shadcn/label.js";
import { RadioGroup, RadioOption } from "../../components/shadcn/radio-group.js";
import { BottomActions, Message, Question, StepScreen } from "../onboarding/common.js";
import { PAYMENT_METHOD_LABELS } from "../invoices/invoice-label.js";

const selectClass = "min-h-12 w-full rounded-[16px] border border-[var(--border-card)] bg-chrome-surface px-4 text-base text-text-primary";

function deviceToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * « Ajouter une recette sans facture » (T2.4) : vente au comptoir, en espèces… Date, montant, moyen de paiement ;
 * vente ou prestation seulement pour une activité mixte. Bandeau [Annuler] de 5 s avant l'enregistrement.
 */
export function AjouterRecette(props: { mixed: boolean; defaultNature: LineNature; vatRates?: number[]; onSchedule: (input: ReceiptInputDto) => void; onBack: () => void }) {
  // T2.4 3c : entreprise qui facture la TVA → le taux est demandé (taux confirmés seulement).
  const rates = props.vatRates ?? [];
  const [vatBp, setVatBp] = useState<string>(rates.length === 1 ? String(rates[0]) : "");
  const [receivedOn, setReceivedOn] = useState(deviceToday());
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState<PaymentMethod>("ESPECES");
  const [nature, setNature] = useState<string>(props.mixed ? "" : props.defaultNature);
  const [client, setClient] = useState("");
  const [reference, setReference] = useState("");
  const [error, setError] = useState<string | null>(null);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(receivedOn)) return setError("Indiquez la date de la recette.");
    if (receivedOn > deviceToday()) return setError("La date ne peut pas être dans le futur.");
    const cents = parseEuros(amount);
    if (cents === null || cents <= 0) return setError("Écrivez le montant reçu en euros, par exemple 120 ou 89,90.");
    if (!nature) return setError("Dites s'il s'agit d'une vente ou d'une prestation.");
    if (client.trim().length > 120 || reference.trim().length > 60) return setError("Texte trop long.");
    if (rates.length > 0 && vatBp === "") return setError("Choisissez le taux de TVA de cette recette.");
    props.onSchedule({
      kind: "RECETTE",
      receivedOn,
      amountCents: cents,
      method,
      nature: nature as LineNature,
      clientLabel: client.trim() || null,
      invoiceId: null,
      reference: reference.trim() || null,
      vatBp: rates.length > 0 ? Number(vatBp) : null,
    });
  }

  return (
    <StepScreen step={null} title="Ajouter une recette">
      <p className="text-base text-text-body">Une vente ou une prestation payée sans facture, par exemple au comptoir.</p>
      {error && <Message tone="warning">{error}</Message>}
      <form id="ajouter-recette" onSubmit={submit} className="flex flex-col gap-4">
        <Label className="flex flex-col gap-2">
          Date
          <Input type="date" className="amount" value={receivedOn} onChange={(e) => setReceivedOn(e.target.value)} />
        </Label>
        <Label className="flex flex-col gap-2">
          Montant reçu (€)
          <Input inputMode="decimal" className="amount" value={amount} onChange={(e) => setAmount(e.target.value)} />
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
        {rates.length > 0 && (
          <Label className="flex flex-col gap-2">
            Taux de TVA compris dans ce montant
            <select className={selectClass} value={vatBp} onChange={(e) => setVatBp(e.target.value)}>
              {rates.length > 1 && <option value="">Choisir</option>}
              {rates.map((r) => (
                <option key={r} value={String(r)}>
                  {(r / 100).toLocaleString("fr-FR", { maximumFractionDigits: 2 })} %
                </option>
              ))}
            </select>
          </Label>
        )}
        {props.mixed && (
          <>
            <Question>C'est…</Question>
            <RadioGroup value={nature} onValueChange={setNature} aria-label="Vente ou prestation">
              <RadioOption value="BIEN" label="Une vente de marchandises" />
              <RadioOption value="SERVICE" label="Une prestation" />
            </RadioGroup>
          </>
        )}
        <Label className="flex flex-col gap-2">
          Client (facultatif)
          <Input value={client} placeholder="Client de passage" onChange={(e) => setClient(e.target.value)} />
        </Label>
        <Label className="flex flex-col gap-2">
          Référence du justificatif (facultatif)
          <Input value={reference} placeholder="Ticket n°…" onChange={(e) => setReference(e.target.value)} />
        </Label>
      </form>
      <BottomActions>
        <Button type="submit" form="ajouter-recette">
          Ajouter
        </Button>
        <Button variant="secondary" onClick={props.onBack}>
          Retour à mes recettes
        </Button>
      </BottomActions>
    </StepScreen>
  );
}
