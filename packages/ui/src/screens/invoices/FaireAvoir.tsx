import { formatQtyNumber, formatQuantity, parseQuantity, type CreditNoteRequest, type InvoiceDetailDto } from "@timbak/shared";
import { useState, type FormEvent } from "react";
import { Button } from "../../components/shadcn/button.js";
import { CheckboxOption } from "../../components/shadcn/checkbox.js";
import { Input } from "../../components/shadcn/input.js";
import { Label } from "../../components/shadcn/label.js";
import { BottomActions, Message, StepScreen } from "../onboarding/common.js";

const areaClass = "min-h-24 w-full rounded-[16px] border border-[var(--border-card)] bg-chrome-surface p-4 text-base text-text-primary outline-none focus:border-accent-primary";

/**
 * « Faire un avoir » (T2.3) : toute la facture ou certaines lignes (jamais plus que le reste non repris). Pour chaque
 * article suivi en stock, « Revient en stock » est décoché par défaut : un avoir est souvent une erreur de prix.
 * « Émettre l'avoir » lance le bandeau de 5 s ; rien n'est envoyé au serveur avant sa fin.
 */
export function FaireAvoir(props: { invoice: InvoiceDetailDto; onSchedule: (req: CreditNoteRequest) => void; onBack: () => void }) {
  const lines = props.invoice.lines.filter((l) => (l.creditableQtyMilli ?? 0) > 0);
  const [mode, setMode] = useState<"TOUT" | "LIGNES">("TOUT");
  const [qty, setQty] = useState<Record<string, string>>({});
  const [stock, setStock] = useState<Record<string, boolean>>({});
  const [allBack, setAllBack] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const anyStocked = lines.some((l) => l.stocked);

  function submit(e: FormEvent) {
    e.preventDefault();
    const r = reason.trim() || null;
    if (mode === "TOUT") return props.onSchedule({ mode: "TOUT", backToStock: allBack, reason: r });
    const chosen: NonNullable<CreditNoteRequest["lines"]> = [];
    for (const l of lines) {
      const text = (qty[l.id] ?? "").trim();
      if (!text) continue;
      const q = parseQuantity(text, l.unit);
      if (typeof q !== "number" || q <= 0) return setError(`Quantité illisible pour « ${l.label} ».`);
      if (q > l.creditableQtyMilli!) return setError(`Pour « ${l.label} », il reste au plus ${formatQuantity(l.creditableQtyMilli!, l.unit)} à reprendre.`);
      chosen.push({ lineId: l.id, qtyMilli: q, backToStock: l.stocked && stock[l.id] === true });
    }
    if (chosen.length === 0) return setError("Indiquez la quantité à reprendre sur au moins une ligne.");
    props.onSchedule({ mode: "LIGNES", lines: chosen, reason: r });
  }

  return (
    <StepScreen step={null} title={`Faire un avoir sur ${props.invoice.number ?? ""}`}>
      {error && <Message tone="warning">{error}</Message>}
      <form id="faire-avoir" onSubmit={submit} className="flex flex-col gap-4">
        <fieldset className="flex flex-col gap-2 border-0 p-0">
          <legend className="pb-2 text-base font-semibold text-text-primary">Que voulez-vous reprendre ?</legend>
          {/* Une facture d'acompte s'annule en entier (ADR-029). */}
          {(props.invoice.kind === "ACOMPTE" ? (["TOUT"] as const) : (["TOUT", "LIGNES"] as const)).map((m) => (
            <label key={m} className="flex min-h-12 items-center gap-3 rounded-[16px] border border-[var(--border-card)] bg-chrome-surface px-4 text-base text-text-primary">
              <input type="radio" name="mode" value={m} checked={mode === m} onChange={() => setMode(m)} className="size-5" />
              {m === "TOUT" ? "Toute la facture (ce qui reste)" : "Certaines lignes"}
            </label>
          ))}
        </fieldset>
        {mode === "TOUT" && anyStocked && <CheckboxOption label="Les articles reviennent en stock" checked={allBack} onCheckedChange={(v) => setAllBack(v === true)} />}
        {mode === "LIGNES" && (
          <ul className="flex flex-col gap-3" aria-label="Lignes à reprendre">
            {lines.map((l) => (
              <li key={l.id} className="flex flex-col gap-2 rounded-[16px] border border-[var(--border-card)] bg-chrome-surface p-4">
                <p className="text-base text-text-primary">{l.label}</p>
                <p className="amount text-base text-text-muted">Reste à reprendre : {formatQuantity(l.creditableQtyMilli!, l.unit)}</p>
                <Label className="flex flex-col gap-2">
                  Quantité à reprendre
                  <Input inputMode="decimal" className="amount" placeholder={formatQtyNumber(l.creditableQtyMilli!)} value={qty[l.id] ?? ""} onChange={(e) => setQty({ ...qty, [l.id]: e.target.value })} />
                </Label>
                {l.stocked && <CheckboxOption label="Revient en stock" checked={stock[l.id] === true} onCheckedChange={(v) => setStock({ ...stock, [l.id]: v === true })} />}
              </li>
            ))}
          </ul>
        )}
        <Label className="flex flex-col gap-2">
          Motif (facultatif, imprimé sur l'avoir)
          <textarea className={areaClass} value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
        </Label>
      </form>
      <BottomActions>
        <Button type="submit" form="faire-avoir">
          Émettre l'avoir
        </Button>
        <Button variant="secondary" onClick={props.onBack}>
          Retour à la facture
        </Button>
      </BottomActions>
    </StepScreen>
  );
}
