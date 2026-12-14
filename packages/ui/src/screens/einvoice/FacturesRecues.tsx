import { formatIsoDate, type EinvoiceStatusDto, type ReceivedInvoiceSummaryDto } from "@timbak/shared";
import { useEffect, useState } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { BottomActions, Message, StepScreen } from "../onboarding/common.js";
import { amountText, connectionText, documentWord, requestText, stateText } from "./einvoice-label.js";

/**
 * Factures reçues (T2.4 étape 3a) : « À regarder » d'abord, puis les autres. Lues toutes les 15 minutes ;
 * [Actualiser] demande une lecture tout de suite. Dirigeant seulement.
 */
export function FacturesRecues(props: { api: ApiClient; refreshKey: number; onOpen: (id: string) => void; onSettings: () => void; onBack: () => void }) {
  const [status, setStatus] = useState<EinvoiceStatusDto | null>(null);
  const [list, setList] = useState<ReceivedInvoiceSummaryDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let alive = true;
    Promise.all([props.api.einvoiceStatus(), props.api.receivedInvoices()]).then(
      ([s, l]) => {
        if (!alive) return;
        setStatus(s);
        setList(l.invoices);
      },
      (e) => alive && setError(errorMessage(e, "recues")),
    );
    return () => {
      alive = false;
    };
  }, [props.api, props.refreshKey, reload]);

  async function refresh() {
    setError(null);
    setInfo(null);
    try {
      await props.api.einvoiceRefresh();
      setInfo("Lecture demandée : les nouvelles factures arrivent dans un instant.");
      // La lecture se fait en tâche de fond : la liste est relue un peu plus tard.
      setTimeout(() => setReload((n) => n + 1), 2000);
      setTimeout(() => setReload((n) => n + 1), 6000);
    } catch (e) {
      setError(errorMessage(e, "recues"));
    }
  }

  const toReview = (list ?? []).filter((i) => i.state === "A_REGARDER");
  const others = (list ?? []).filter((i) => i.state !== "A_REGARDER");
  const notActive = status !== null && status.state !== "ACTIF" && status.state !== "NON_INSCRIT" && status.state !== "EN_VERIFICATION";
  return (
    <StepScreen step={null} title="Factures reçues">
      {error && <Message tone="warning">{error}</Message>}
      {info && <Message tone="info">{info}</Message>}
      {status && status.state !== "ACTIF" && <Message tone="pending">{status.state === "AUCUN" ? "Activez vos factures électroniques pour recevoir ici les factures de vos fournisseurs." : connectionText(status.state).text}</Message>}
      {status && !notActive && (
        <Button variant="secondary" className="self-start" onClick={() => void refresh()}>
          Actualiser
        </Button>
      )}
      {list && list.length === 0 && status?.state === "ACTIF" && <p className="text-base text-text-body">Aucune facture reçue pour l'instant.</p>}
      {toReview.length > 0 && <Section title={`À regarder (${toReview.length})`} rows={toReview} onOpen={props.onOpen} />}
      {others.length > 0 && <Section title="Validées, payées, refusées" rows={others} onOpen={props.onOpen} />}
      <BottomActions>
        {notActive && <Button onClick={props.onSettings}>{status?.state === "AUCUN" ? "Activer mes factures électroniques" : "Voir le réglage"}</Button>}
        {!notActive && (
          <Button variant="link" onClick={props.onSettings}>
            Réglages des factures électroniques
          </Button>
        )}
        <Button variant="secondary" onClick={props.onBack}>
          Retour
        </Button>
      </BottomActions>
    </StepScreen>
  );
}

function Section(props: { title: string; rows: ReceivedInvoiceSummaryDto[]; onOpen: (id: string) => void }) {
  return (
    <section aria-label={props.title} className="flex flex-col gap-2">
      <h2 className="text-lg font-semibold text-text-primary">{props.title}</h2>
      <ul className="flex flex-col gap-2">
        {props.rows.map((i) => {
          const st = stateText(i.state);
          const follow = requestText(i.request);
          return (
            <li key={i.id}>
              <button type="button" onClick={() => props.onOpen(i.id)} className="flex min-h-12 w-full flex-col rounded-xl border border-[var(--border-card)] p-3 text-left hover:bg-chrome-hover">
                <span className="flex justify-between gap-3 text-base text-text-primary">
                  <span className="font-semibold">{i.sellerName ?? "Fournisseur inconnu"}</span>
                  <span className="amount whitespace-nowrap">{amountText(i)}</span>
                </span>
                <span className="flex justify-between gap-3 text-base text-text-muted">
                  <span>
                    {documentWord(i.isCreditNote)} {i.number ?? ""} {i.issueDate && <span className="amount whitespace-nowrap">· {formatIsoDate(i.issueDate)}</span>}
                  </span>
                  <span>{i.state === "A_REGARDER" && i.dueDate && !i.isCreditNote ? <span className="amount whitespace-nowrap">échéance {formatIsoDate(i.dueDate)}</span> : st.text}</span>
                </span>
                {follow && <span className="text-base text-status-pending">{follow}</span>}
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
