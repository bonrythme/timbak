import { formatQuantity, type AcceptResultDto, type QuoteDetailDto } from "@timbak/shared";
import { useState } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { TONE_CLASS } from "../catalog/stock-label.js";
import { BottomActions, Message, StepScreen } from "../onboarding/common.js";
import { frDate, frDateParis, frTimeParis, quoteStateLabel } from "./quote-label.js";
import { QuoteBody } from "./QuoteBody.js";

type Confirm = "accept-expired" | "refuse" | "correct" | "cancel" | null;

const CONFIRM_TEXT: Record<Exclude<Confirm, null>, { text: string; yes: string }> = {
  "accept-expired": { text: "", yes: "Oui, le client a accepté" },
  refuse: { text: "Le client a refusé ce devis ? Le devis sera classé « Refusé ».", yes: "Oui, il a refusé" },
  correct: { text: "Une copie modifiable va s'ouvrir. Ce devis signé sera classé « Remplacé ».", yes: "Oui, corriger" },
  cancel: { text: "Annuler ce devis accepté ? Le stock réservé sera rendu.", yes: "Oui, annuler le devis" },
};

/** Devis signé (T2.2) : il ne se modifie plus. Envoyer au client, télécharger, noter sa réponse, corriger. */
export function DevisSigne(props: {
  api: ApiClient;
  quote: QuoteDetailDto;
  result: AcceptResultDto | null;
  acceptPending: boolean;
  /** Un envoi au client est dans son délai d'annulation (T2.2 étape 2). */
  sendPending: boolean;
  canDownload: boolean;
  onAccept: (q: QuoteDetailDto) => void;
  onSend: (q: QuoteDetailDto) => void;
  onChanged: (q: QuoteDetailDto, message: string) => void;
  onCorrected: (draft: QuoteDetailDto) => void;
  /** Devis accepté : préparer la facture (T2.3). */
  onInvoice?: (q: QuoteDetailDto) => Promise<void>;
  onOpenInvoice?: (invoiceId: string) => void;
  onBack: () => void;
}) {
  const q = props.quote;
  const [confirm, setConfirm] = useState<Confirm>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const state = quoteStateLabel(q.displayState, q.validUntil);
  const waiting = q.status === "SIGNE";
  const sendable = q.status === "SIGNE" || q.status === "ACCEPTE";
  // Devis accepté pas encore facturé : « Facturer ce devis » devient l'action principale (T2.3).
  const toInvoice = q.status === "ACCEPTE" && q.invoice === null && props.onInvoice !== undefined;

  async function invoice() {
    if (!props.onInvoice) return;
    setBusy(true);
    setError(null);
    try {
      await props.onInvoice(q);
    } catch (e) {
      setError(errorMessage(e, "facture"));
      setBusy(false);
    }
  }

  async function download() {
    setError(null);
    try {
      const pdf = await props.api.quotePdf(q.id);
      if (!pdf) return setError("Le PDF de ce devis est introuvable.");
      const url = URL.createObjectURL(new Blob([pdf], { type: "application/pdf" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `${q.number ?? "devis"}.pdf`;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  async function confirmed(kind: Exclude<Confirm, null>) {
    setConfirm(null);
    if (kind === "accept-expired") return props.onAccept(q);
    setBusy(true);
    setError(null);
    try {
      if (kind === "refuse") props.onChanged(await props.api.refuseQuote(q.id), "Devis classé « Refusé ».");
      else if (kind === "cancel") props.onChanged(await props.api.cancelQuote(q.id), "Devis annulé : le stock réservé est rendu.");
      else props.onCorrected(await props.api.correctQuote(q.id));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const r = props.result;
  return (
    <StepScreen step={null} title={`Devis ${q.number ?? ""}`}>
      <div className="flex flex-col gap-1">
        {q.signedAt && (
          <p className="amount text-base text-text-body">
            Signé le {frDateParis(q.signedAt)}
            {q.validUntil ? ` · valable jusqu'au ${frDate(q.validUntil)}` : ""}
          </p>
        )}
        <p className={`text-base font-semibold ${TONE_CLASS[state.tone]}`}>{props.acceptPending ? "Accord en cours d'enregistrement…" : state.text}</p>
        {props.sendPending ? (
          <p className="text-base text-status-pending">Envoi au client en cours…</p>
        ) : (
          q.lastEmail && (
            <p className="amount text-base text-status-success">
              Envoyé le {frDateParis(q.lastEmail.at)} à {frTimeParis(q.lastEmail.at)} à {q.lastEmail.to}
            </p>
          )
        )}
      </div>
      {q.invoice && (
        <Button variant="link" className="w-auto justify-start" onClick={() => props.onOpenInvoice?.(q.invoice!.id)}>
          {q.invoice.number ? `Facturé : ${q.invoice.number}` : "Facture en brouillon : la reprendre"}
        </Button>
      )}
      {error && <Message tone="warning">{error}</Message>}
      {r && !r.alreadyAccepted && (
        <section aria-label="Stock" className="flex flex-col gap-1 rounded-[16px] border border-[var(--border-card)] p-4">
          <p className="text-base font-semibold text-status-success">Devis accepté.</p>
          {r.reserved.length > 0 && <p className="amount text-base text-text-body">Stock réservé : {r.reserved.map((x) => `${x.label} × ${formatQuantity(x.qtyMilli, x.unit)}`).join(", ")}.</p>}
          {r.toOrder.map((x) => (
            <p key={x.label} className="amount text-base font-semibold text-status-pending">
              À commander : {x.label} × {formatQuantity(x.missingMilli, x.unit)}
            </p>
          ))}
        </section>
      )}
      {q.status === "REMPLACE" && <p className="text-base text-text-muted">Ce devis a été remplacé par une version corrigée.</p>}
      <QuoteBody q={q} />
      {confirm && (
        <section aria-label="Confirmation" className="flex flex-col gap-2 rounded-[16px] border border-status-pending/40 p-4">
          <p className="text-base text-text-body">{confirm === "accept-expired" ? `Ce devis a expiré le ${q.validUntil ? frDate(q.validUntil) : ""}. L'accepter quand même ?` : CONFIRM_TEXT[confirm].text}</p>
          <Button variant="secondary" onClick={() => void confirmed(confirm)} disabled={busy}>
            {CONFIRM_TEXT[confirm].yes}
          </Button>
          <Button variant="link" onClick={() => setConfirm(null)}>
            Non
          </Button>
        </section>
      )}
      <BottomActions>
        {toInvoice && (
          <Button disabled={busy} onClick={() => void invoice()}>
            Facturer ce devis
          </Button>
        )}
        {sendable && !props.sendPending && (
          <Button variant={toInvoice || q.invoice ? "secondary" : "primary"} disabled={busy} onClick={() => props.onSend(q)}>
            Envoyer au client
          </Button>
        )}
        {props.canDownload && (
          <Button variant="secondary" onClick={() => void download()}>
            Télécharger le PDF
          </Button>
        )}
        {waiting && !props.acceptPending && (
          <>
            <Button variant="secondary" disabled={busy} onClick={() => (q.displayState === "EXPIRE" ? setConfirm("accept-expired") : props.onAccept(q))}>
              Le client a accepté
            </Button>
            <Button variant="link" disabled={busy} onClick={() => setConfirm("refuse")}>
              Le client a refusé
            </Button>
            <Button variant="link" disabled={busy} onClick={() => setConfirm("correct")}>
              Corriger ce devis
            </Button>
          </>
        )}
        {q.status === "ACCEPTE" && !q.invoice && (
          <Button variant="link" disabled={busy} onClick={() => setConfirm("cancel")}>
            Annuler ce devis
          </Button>
        )}
        <Button variant="secondary" onClick={props.onBack}>
          Retour à mes devis
        </Button>
      </BottomActions>
    </StepScreen>
  );
}
