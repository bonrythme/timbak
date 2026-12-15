import { categoryLabel, COUNTED_CATEGORIES, formatBasisPoints, parseEuros, type ClassifyInput, type CountedCategory } from "@timbak/shared";
import { useState, type FormEvent } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { Input } from "../../components/shadcn/input.js";
import { Label } from "../../components/shadcn/label.js";
import { BottomActions, Message, StepScreen } from "../onboarding/common.js";

const selectClass = "min-h-12 w-full rounded-[16px] border border-[var(--border-card)] bg-chrome-surface px-4 text-base text-text-primary";

function deviceToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * « Ajouter un frais » (T2.6 étape 2, ADR-037) : un paiement en espèces, un ticket, un achat avec une carte personnelle.
 * Le frais et son classement sont écrits ensemble par le serveur. TVA demandée seulement si l'entreprise la facture,
 * jamais devinée : taux de la table, montant du ticket, pas de TVA, non récupérable ou « je ne sais pas ».
 */
export function AjouterFrais(props: { api: ApiClient; chargesVat: boolean; vatRates: number[]; onDone: () => void; onBack: () => void }) {
  const [spentOn, setSpentOn] = useState(deviceToday());
  const [supplier, setSupplier] = useState("");
  const [label, setLabel] = useState("");
  const [amount, setAmount] = useState("");
  const [category, setCategory] = useState<CountedCategory | "">("");
  const [vat, setVat] = useState("");
  const [vatAmount, setVatAmount] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(spentOn)) return setError("Indiquez la date du frais.");
    if (spentOn > deviceToday()) return setError("La date ne peut pas être dans le futur.");
    if (!supplier.trim()) return setError("Indiquez à qui vous avez payé.");
    const cents = parseEuros(amount);
    if (cents === null || cents <= 0) return setError("Écrivez le montant payé en euros, par exemple 62,40.");
    if (!category) return setError("Choisissez une catégorie.");
    let v: ClassifyInput["vat"] = null;
    if (props.chargesVat) {
      if (!vat) return setError("Choisissez la TVA (ou « je ne sais pas »).");
      if (vat.startsWith("TAUX:")) v = { mode: "TAUX", rateBp: Number(vat.slice(5)) };
      else if (vat === "MONTANT") {
        const t = parseEuros(vatAmount);
        if (t === null) return setError("Indiquez le montant de TVA écrit sur le ticket.");
        v = { mode: "MONTANT", cents: t };
      } else v = { mode: vat as "SANS_TVA" | "NON_RECUPERABLE" | "INCONNUE" };
    }
    setBusy(true);
    try {
      await props.api.addExpense({
        spentOn,
        supplier: supplier.trim(),
        label: label.trim() || null,
        amountTtcCents: cents,
        classification: { category, notReason: null, vat: v, amounts: null, suggestedBy: "AUCUN" },
      });
      props.onDone();
    } catch (err) {
      setError(errorMessage(err, "frais"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <StepScreen step={null} title="Ajouter un frais">
      <p className="text-base text-text-body">Un paiement en espèces, un ticket, un achat payé avec votre carte personnelle.</p>
      {error && <Message tone="warning">{error}</Message>}
      <form id="ajouter-frais" onSubmit={(e) => void submit(e)} className="flex flex-col gap-4">
        <Label className="flex flex-col gap-2">
          Date
          <Input type="date" value={spentOn} max={deviceToday()} onChange={(e) => setSpentOn(e.target.value)} />
        </Label>
        <Label className="flex flex-col gap-2">
          À qui
          <Input value={supplier} maxLength={120} onChange={(e) => setSupplier(e.target.value)} placeholder="Par exemple : Station Total" />
        </Label>
        <Label className="flex flex-col gap-2">
          Quoi (facultatif)
          <Input value={label} maxLength={200} onChange={(e) => setLabel(e.target.value)} />
        </Label>
        <Label className="flex flex-col gap-2">
          Montant payé (€)
          <Input inputMode="decimal" className="amount" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="62,40" />
        </Label>
        <Label className="flex flex-col gap-2">
          Catégorie
          <select aria-label="Catégorie" className={selectClass} value={category} onChange={(e) => setCategory(e.target.value as CountedCategory | "")}>
            <option value="">Choisir</option>
            {COUNTED_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {categoryLabel(c)}
              </option>
            ))}
          </select>
        </Label>
        {props.chargesVat && (
          <Label className="flex flex-col gap-2">
            TVA
            <select aria-label="TVA" className={selectClass} value={vat} onChange={(e) => setVat(e.target.value)}>
              <option value="">Choisir</option>
              {props.vatRates.map((bp) => (
                <option key={bp} value={`TAUX:${bp}`}>
                  TVA {formatBasisPoints(bp)}
                </option>
              ))}
              <option value="MONTANT">Montant de TVA du ticket</option>
              <option value="SANS_TVA">Pas de TVA</option>
              <option value="NON_RECUPERABLE">TVA non récupérable</option>
              <option value="INCONNUE">Je ne sais pas</option>
            </select>
          </Label>
        )}
        {props.chargesVat && vat === "MONTANT" && (
          <Label className="flex flex-col gap-2">
            TVA écrite sur le ticket (€)
            <Input inputMode="decimal" className="amount" value={vatAmount} onChange={(e) => setVatAmount(e.target.value)} />
          </Label>
        )}
      </form>
      <BottomActions>
        <Button type="submit" form="ajouter-frais" disabled={busy}>
          Ajouter le frais
        </Button>
        <Button variant="secondary" onClick={props.onBack}>
          Retour
        </Button>
      </BottomActions>
    </StepScreen>
  );
}
