import { formatQuantity, parseQuantity, UNIT_LABELS, type CatalogItemAdminDto } from "@timbak/shared";
import { useState, type FormEvent } from "react";
import { Button } from "../../components/shadcn/button.js";
import { Input } from "../../components/shadcn/input.js";
import { Label } from "../../components/shadcn/label.js";
import { BottomActions, Message, StepScreen } from "../onboarding/common.js";

/**
 * Réception ou recompte (T2.1). « Enregistrer » ne fait que programmer l'enregistrement : il part au bout de 5 s,
 * sauf [Annuler]. L'écart affiché est un aperçu ; le serveur le recalcule sur le stock à jour.
 */
export function SaisieStock(props: { item: CatalogItemAdminDto; mode: "reception" | "recount"; onSchedule: (quantity: string, note: string) => void; onBack: () => void }) {
  const { item, mode } = props;
  const [qty, setQty] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const parsed = qty.trim() ? parseQuantity(qty, item.unit) : null;
  const physical = item.stock?.physicalMilli ?? 0;
  const diff = typeof parsed === "number" && mode === "recount" ? parsed - physical : null;

  function submit(e: FormEvent) {
    e.preventDefault();
    if (typeof parsed !== "number" || (mode === "reception" && parsed === 0)) {
      return setError(parsed && typeof parsed === "object" && parsed.error === "UNITE_ENTIERE" ? "Cette unité se compte en nombres entiers." : "Écrivez une quantité, par exemple 10 ou 12,5.");
    }
    props.onSchedule(qty.trim(), note.trim());
  }

  return (
    <StepScreen step={null} title={mode === "reception" ? "Réception" : "J'ai recompté"}>
      <p className="text-base text-text-body">{item.label}</p>
      {error && <Message tone="warning">{error}</Message>}
      <form id="saisie" onSubmit={submit} className="flex flex-col gap-5">
        <Label className="flex flex-col gap-2">
          {mode === "reception" ? "Combien en avez-vous reçu ?" : "Combien en avez-vous vraiment ?"} ({UNIT_LABELS[item.unit].plural})
          <Input inputMode="decimal" className="amount" autoFocus value={qty} onChange={(e) => setQty(e.target.value)} />
        </Label>
        {mode === "recount" && <p className="amount text-base text-text-muted">Enregistré aujourd'hui : {formatQuantity(physical, item.unit)}</p>}
        {diff !== null && (
          <p className="amount text-base text-text-body" aria-live="polite">
            Écart : {diff > 0 ? "+" : ""}
            {formatQuantity(diff, item.unit)}
          </p>
        )}
        <Label className="flex flex-col gap-2">
          Note (facultatif)
          <Input value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />
        </Label>
      </form>
      <BottomActions>
        <Button type="submit" form="saisie">
          Enregistrer
        </Button>
        <Button variant="secondary" onClick={props.onBack}>
          Retour
        </Button>
      </BottomActions>
    </StepScreen>
  );
}
