import { HomeBackButton } from "../../components/HomeBackButton.js";
import { formatCents, type InvoiceListItemDto } from "@timbak/shared";
import { useEffect, useState } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { TONE_CLASS } from "../catalog/stock-label.js";
import { BottomActions, Message, StepScreen } from "../onboarding/common.js";
import { Page } from "../../components/Page.js";
import { OUTGOING_TONE_CLASS, outgoingStatusText } from "../einvoice/outgoing-label.js";
import { invoiceLabel, kindPrefix, shownTotal } from "./invoice-label.js";

/** Mes factures (T2.3) : plus récent en haut, un seul bouton principal « Nouvelle facture ». Avoirs en négatif. */
export function MesFactures(props: { api: ApiClient; refreshKey: number; onOpen: (i: InvoiceListItemDto) => void; onNew: () => Promise<void>; onSettings: () => void; onBack: () => void }) {
  const [list, setList] = useState<InvoiceListItemDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    props.api.invoices().then(
      (l) => alive && setList(l),
      (e) => alive && setError(errorMessage(e, "facture")),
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
      setError(errorMessage(e, "facture"));
      setBusy(false);
    }
  }

  return (
    <Page
      title="Mes factures"
      primary={
          <Button onClick={() => void create()} disabled={busy}>
            Nouvelle facture
          </Button>
      }
      actions={
        <>
          <Button variant="link" onClick={props.onSettings}>
            Réglages des factures
          </Button>
          <HomeBackButton onClick={props.onBack}>
            Retour à l'accueil
          </HomeBackButton>
        </>
      }
    >
      {error && <Message tone="warning">{error}</Message>}
      {list !== null && list.length === 0 && <p className="text-base text-text-body">Aucune facture pour l'instant. Facturez un devis accepté, ou créez une facture directement.</p>}
      <ul className="flex flex-col gap-2" aria-label="Factures">
        {(list ?? []).map((i) => {
          const s = invoiceLabel(i);
          const prefix = kindPrefix(i);
          return (
            <li key={i.id}>
              <button type="button" onClick={() => props.onOpen(i)} className="flex min-h-12 w-full flex-col gap-1 rounded-[16px] border border-[var(--border-card)] bg-chrome-surface px-4 py-3 text-left hover:bg-chrome-hover">
                <span className="flex w-full items-baseline justify-between gap-3">
                  <span className="text-base font-semibold text-text-primary">
                    {prefix && <span>{prefix} </span>}
                    <span className="amount">{i.number ?? "Brouillon"}</span> · {i.clientName ?? "Sans client"}
                  </span>
                  <span className="amount whitespace-nowrap text-base text-text-body">{formatCents(shownTotal(i))} TTC</span>
                </span>
                <span className={`amount text-base ${TONE_CLASS[s.tone]}`}>{s.text}</span>
                {i.einvoice && <span className={`text-base ${OUTGOING_TONE_CLASS[outgoingStatusText(i.einvoice).tone]}`}>Plateforme : {outgoingStatusText(i.einvoice).text}</span>}
              </button>
            </li>
          );
        })}
      </ul>
    </Page>
  );
}
