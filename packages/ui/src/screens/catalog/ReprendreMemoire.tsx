import type { CompanyMemory } from "@timbak/shared";
import { useEffect, useState } from "react";
import { ApiError, errorMessage, type ApiClient } from "../../api/client.js";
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
      // Doublons (sans casse) retirés ; une prestation sans prix n'est pas cochée d'office.
      const seen = new Set<string>();
      const list = (o.memory?.offers ?? []).filter((x) => {
        const k = x.label.trim().toLocaleLowerCase("fr");
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
      setOffers(list);
      setChecked(list.map((x) => x.usualPriceCents !== null));
    }, (e) => setError(errorMessage(e)));
  }, [props.api]);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      for (const [i, o] of offers.entries()) {
        if (!checked[i]) continue;
        try {
          await props.api.createItem({ kind: "PRESTATION", label: o.label, reference: null, unit: "FORFAIT", unitPriceCents: o.usualPriceCents ?? 0, vatCategory: "NORMAL", purchasePriceCents: null });
        } catch (err) {
          // Déjà dans le catalogue (nouvel essai après une coupure) : on passe à la suivante.
          if (!(err instanceof ApiError && err.code === "NOM_EN_DOUBLE")) throw err;
        }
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
            key={i}
            label={o.usualPriceCents === null ? `${o.label} — sans prix (0 €, à compléter ensuite)` : `${o.label} — ${formatCents(o.usualPriceCents)}`}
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
