import type { CompanyMemory } from "@timbak/shared";
import { useEffect, useState } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { CheckboxOption } from "../../components/shadcn/checkbox.js";
import { BottomActions, Message, StepScreen } from "../onboarding/common.js";
import { formatCents } from "./stock-label.js";

/**
 * Reprendre les prestations de la Mémoire d'entreprise dans un catalogue vide (T2.1). Rien n'est enregistré avant
 * le clic ; aucune IA : simple recopie. Prestation, au forfait, TVA normale ; tout reste modifiable ensuite.
 */
export function ReprendreMemoire(props: { api: ApiClient; onDone: () => void; onBack: () => void }) {
  const [offers, setOffers] = useState<CompanyMemory["offers"]>([]);
  const [checked, setChecked] = useState<boolean[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    props.api.onboarding().then((o) => {
      const list = o.memory?.offers ?? [];
      setOffers(list);
      setChecked(list.map(() => true));
    }, (e) => setError(errorMessage(e)));
  }, [props.api]);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      for (const [i, o] of offers.entries()) {
        if (!checked[i]) continue;
        await props.api.createItem({ kind: "PRESTATION", label: o.label, reference: null, unit: "FORFAIT", unitPriceCents: o.usualPriceCents ?? 0, vatCategory: "NORMAL", purchasePriceCents: null });
      }
      props.onDone();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <StepScreen step={null} title="Reprendre mes prestations">
      <p className="text-base text-text-body">D'après votre façon de travailler. Décochez ce que vous ne voulez pas garder.</p>
      {error && <Message tone="warning">{error}</Message>}
      <div className="flex flex-col gap-2">
        {offers.map((o, i) => (
          <CheckboxOption
            key={o.label}
            label={o.usualPriceCents === null ? `${o.label} — prix à compléter` : `${o.label} — ${formatCents(o.usualPriceCents)}`}
            checked={checked[i] ?? false}
            onCheckedChange={(v) => setChecked(checked.map((c, j) => (j === i ? v === true : c)))}
          />
        ))}
      </div>
      <BottomActions>
        <Button disabled={busy || !checked.some(Boolean)} onClick={() => void save()}>
          Enregistrer
        </Button>
        <Button variant="secondary" onClick={props.onBack}>
          Retour
        </Button>
      </BottomActions>
    </StepScreen>
  );
}
