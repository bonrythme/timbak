import { INVOICE_LIMITS, invoiceSettingsSchema, parseEuros, VAT_NUMBER_PATTERN, type InvoiceSettingsDto } from "@timbak/shared";
import { useEffect, useState, type FormEvent } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { CheckboxOption } from "../../components/shadcn/checkbox.js";
import { Input } from "../../components/shadcn/input.js";
import { Label } from "../../components/shadcn/label.js";
import { priceInput } from "../catalog/stock-label.js";
import { BottomActions, Message, Question, StepScreen } from "../onboarding/common.js";
import { PAYMENT_DAY_CHOICES, paymentDaysLabel } from "./invoice-label.js";

const selectClass = "min-h-12 w-full rounded-[16px] border border-[var(--border-card)] bg-chrome-surface px-4 text-base text-text-primary";

/**
 * Réglages des factures (T2.3) : délai de paiement, mentions, numéro de TVA (proposé à partir du SIREN, jamais utilisé
 * sans votre confirmation), capital, immatriculation. Numéro de départ : réglable une seule fois, avant la première
 * facture de l'année. Un seul bouton principal.
 */
export function ReglagesFactures(props: { api: ApiClient; onSaved: () => void; onBack: () => void }) {
  const [s, setS] = useState<InvoiceSettingsDto | null>(null);
  const [vat, setVat] = useState("");
  const [capital, setCapital] = useState("");
  const [lastNumber, setLastNumber] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function load(v: InvoiceSettingsDto) {
    setS(v);
    setVat(v.vatNumber ?? v.proposedVatNumber ?? "");
    setCapital(v.shareCapitalCents ? priceInput(v.shareCapitalCents) : "");
  }

  useEffect(() => {
    props.api.invoiceSettings().then(load, (e) => setError(errorMessage(e, "facture")));
  }, [props.api]);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!s) return;
    const vatNumber = vat.replace(/\s/g, "").toUpperCase();
    if (vatNumber && !VAT_NUMBER_PATTERN.test(vatNumber)) return setError("Ce numéro de TVA n'a pas la bonne forme : FR, 2 caractères, puis les 9 chiffres du SIREN.");
    if (s.vatNumberConfirmed && !vatNumber) return setError("Indiquez votre numéro de TVA, ou décochez la confirmation.");
    const cap = capital.trim() ? parseEuros(capital) : null;
    if (capital.trim() && (cap === null || cap < 1 || cap > INVOICE_LIMITS.maxShareCapitalCents)) return setError("Écrivez le capital en euros, par exemple 1 000.");
    const body = invoiceSettingsSchema.safeParse({
      paymentDays: s.paymentDays,
      latePenaltyText: s.latePenaltyText.trim(),
      discountText: s.discountText.trim(),
      vatNumber: vatNumber || null,
      vatNumberConfirmed: s.vatNumberConfirmed,
      shareCapitalCents: cap,
      registration: s.registration?.trim() || null,
      vatOnDebits: s.vatOnDebits,
      approvedCenter: s.approvedCenter,
    });
    if (!body.success) return setError("Vérifiez les phrases : elles ne peuvent pas être vides.");
    setBusy(true);
    setError(null);
    try {
      await props.api.saveInvoiceSettings(body.data);
      props.onSaved();
    } catch (err) {
      setError(errorMessage(err, "facture"));
      setBusy(false);
    }
  }

  async function saveStart() {
    const n = /^\d{1,6}$/.test(lastNumber.trim()) ? Number(lastNumber.trim()) : NaN;
    if (Number.isNaN(n)) return setError("Écrivez le numéro de votre dernière facture de l'année, par exemple 41.");
    setBusy(true);
    setError(null);
    try {
      load(await props.api.setCounterStart(n));
      setInfo(`C'est noté : votre prochaine facture portera le numéro ${n + 1}.`);
    } catch (err) {
      setError(errorMessage(err, "facture"));
    } finally {
      setBusy(false);
    }
  }

  const days = s ? [...new Set<number>([...PAYMENT_DAY_CHOICES, s.paymentDays])].sort((a, b) => a - b) : [];
  return (
    <StepScreen step={null} title="Réglages des factures">
      {error && <Message tone="warning">{error}</Message>}
      {info && <Message tone="info">{info}</Message>}
      {s && (
        <form id="reglages-factures" onSubmit={save} className="flex flex-col gap-5">
          <fieldset disabled={busy} className="flex min-w-0 flex-col gap-5 border-0 p-0">
            <Label className="flex flex-col gap-2">
              Délai de paiement par défaut
              <select className={selectClass} value={s.paymentDays} onChange={(e) => setS({ ...s, paymentDays: Number(e.target.value) })}>
                {days.map((d) => (
                  <option key={d} value={d}>
                    {paymentDaysLabel(d)}
                  </option>
                ))}
              </select>
            </Label>
            <Label className="flex flex-col gap-2">
              Phrase sur les pénalités de retard
              <Input value={s.latePenaltyText} maxLength={300} onChange={(e) => setS({ ...s, latePenaltyText: e.target.value })} />
            </Label>
            <Label className="flex flex-col gap-2">
              Remise pour paiement en avance
              <Input value={s.discountText} maxLength={200} onChange={(e) => setS({ ...s, discountText: e.target.value })} />
            </Label>
            <Question>Votre numéro de TVA</Question>
            {!s.vatNumber && s.proposedVatNumber && <p className="text-base text-text-muted">Numéro calculé à partir de votre SIREN. Vérifiez-le sur un ancien document avant de le confirmer.</p>}
            <Label className="flex flex-col gap-2">
              Numéro de TVA intracommunautaire
              <Input className="amount" value={vat} maxLength={20} placeholder="FR00123456789" onChange={(e) => setVat(e.target.value)} />
            </Label>
            <CheckboxOption label="Je confirme ce numéro de TVA" checked={s.vatNumberConfirmed} onCheckedChange={(v) => setS({ ...s, vatNumberConfirmed: v === true })} />
            <Question>Votre entreprise</Question>
            <Label className="flex flex-col gap-2">
              Capital (sociétés seulement, en euros)
              <Input inputMode="decimal" className="amount" value={capital} onChange={(e) => setCapital(e.target.value)} />
            </Label>
            <Label className="flex flex-col gap-2">
              Immatriculation (facultatif, par exemple « RCS Saint-Denis 812 345 678 »)
              <Input value={s.registration ?? ""} maxLength={120} onChange={(e) => setS({ ...s, registration: e.target.value || null })} />
            </Label>
            <CheckboxOption label="J'ai choisi de payer la TVA dès la facture (option sur les débits)" checked={s.vatOnDebits} onCheckedChange={(v) => setS({ ...s, vatOnDebits: v === true })} />
            <CheckboxOption label="Je suis membre d'un centre de gestion agréé" checked={s.approvedCenter} onCheckedChange={(v) => setS({ ...s, approvedCenter: v === true })} />
          </fieldset>
        </form>
      )}
      {s?.counterStartOpen && (
        <section aria-label="Numéro de départ" className="flex flex-col gap-2 rounded-[16px] border border-[var(--border-card)] p-4">
          <p className="text-base font-semibold text-text-primary">Vous facturiez déjà avec un autre outil en {s.counterYear} ?</p>
          <p className="text-base text-text-body">Indiquez le numéro de votre dernière facture de {s.counterYear} : Timbak continuera à la suite, sans trou. Ce réglage se fait une seule fois, avant votre première facture de l'année.</p>
          <Label className="flex flex-col gap-2">
            Numéro de ma dernière facture
            <Input inputMode="numeric" className="amount" value={lastNumber} maxLength={6} onChange={(e) => setLastNumber(e.target.value)} />
          </Label>
          <Button variant="secondary" disabled={busy} onClick={() => void saveStart()}>
            Continuer la numérotation
          </Button>
        </section>
      )}
      <BottomActions>
        <Button type="submit" form="reglages-factures" disabled={busy || !s}>
          Enregistrer
        </Button>
        <Button variant="secondary" onClick={props.onBack}>
          Retour
        </Button>
      </BottomActions>
    </StepScreen>
  );
}
