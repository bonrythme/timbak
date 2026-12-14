import { formatCents, type QuoteListItemDto } from "@timbak/shared";
import { useEffect, useState } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { TONE_CLASS } from "../catalog/stock-label.js";
import { BottomActions, Message, StepScreen } from "../onboarding/common.js";
import { quoteStateLabel } from "./quote-label.js";

/** Mes devis (T2.2) : plus récent en haut, un seul bouton principal « Nouveau devis » ; « Dicter un devis » à côté (T2.2 étape 2). */
export function MesDevis(props: { api: ApiClient; refreshKey: number; onOpen: (q: QuoteListItemDto) => void; onNew: () => Promise<void>; onDictate: () => void; onSettings: () => void; onBack: () => void }) {
  const [quotes, setQuotes] = useState<QuoteListItemDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    props.api.quotes().then(
      (list) => alive && setQuotes(list),
      (e) => alive && setError(errorMessage(e)),
    );
    return () => {
      alive = false;
    };
  }, [props.api, props.refreshKey]);

  async function create() {
    setBusy(true);
    setError(null);
    try {
      await props.onNew();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }

  return (
    <StepScreen step={null} title="Mes devis">
      {error && <Message tone="warning">{error}</Message>}
      {quotes !== null && quotes.length === 0 && <p className="text-base text-text-body">Aucun devis pour l'instant. Votre premier devis prend deux minutes.</p>}
      <ul className="flex flex-col gap-2" aria-label="Devis">
        {(quotes ?? []).map((q) => {
          const s = quoteStateLabel(q.displayState, q.validUntil);
          return (
            <li key={q.id}>
              <button type="button" onClick={() => props.onOpen(q)} className="flex min-h-12 w-full flex-col gap-1 rounded-[16px] border border-[var(--border-card)] bg-chrome-surface px-4 py-3 text-left hover:bg-chrome-hover">
                <span className="flex w-full items-baseline justify-between gap-3">
                  <span className="text-base font-semibold text-text-primary">
                    <span className="amount">{q.number ?? "Brouillon"}</span> · {q.clientName ?? "Sans client"}
                  </span>
                  <span className="amount whitespace-nowrap text-base text-text-body">{formatCents(q.totalTtcCents)} TTC</span>
                </span>
                <span className={`text-base ${TONE_CLASS[s.tone]}`}>{s.text}</span>
              </button>
            </li>
          );
        })}
      </ul>
      <BottomActions>
        <Button onClick={() => void create()} disabled={busy}>
          Nouveau devis
        </Button>
        <Button variant="secondary" onClick={props.onDictate} disabled={busy}>
          Dicter un devis
        </Button>
        <Button variant="link" onClick={props.onSettings}>
          Réglages des devis
        </Button>
        <Button variant="secondary" onClick={props.onBack}>
          Retour à l'accueil
        </Button>
      </BottomActions>
    </StepScreen>
  );
}
