import { formatBasisPoints, formatCents, formatIsoDate, type ReceivedInvoiceDetailDto, type RefusalReason, type StatusRequestBody } from "@timbak/shared";
import { useEffect, useState } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { Input } from "../../components/shadcn/input.js";
import { Label } from "../../components/shadcn/label.js";
import { BottomActions, Message, StepScreen } from "../onboarding/common.js";
import { amountText, documentWord, primaryAction, reasonOptions, requestText, stateText } from "./einvoice-label.js";

/** Jour de l'appareil, « 2026-12-14 » (date de paiement proposée, modifiable). */
function deviceToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * Une facture reçue (T2.4 étape 3a) : le PDF, puis ce que le code a lu dans la facture (jamais l'assistant).
 * Un seul bouton principal selon l'état : [C'est bon] puis [Je l'ai payée] ; « Refuser » avant « C'est bon » seulement.
 * Chaque geste part 5 secondes plus tard (bandeau [Annuler]).
 */
export function FactureRecue(props: {
  api: ApiClient;
  id: string;
  refreshKey: number;
  canDownload: boolean;
  /** Un geste vient d'être demandé et attend la fin du bandeau. */
  pending: boolean;
  onStatus: (invoice: ReceivedInvoiceDetailDto, body: StatusRequestBody) => void;
  onBack: () => void;
}) {
  const [i, setI] = useState<ReceivedInvoiceDetailDto | null>(null);
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState<"paid" | "refuse" | null>(null);
  const [paidOn, setPaidOn] = useState(deviceToday());
  const [reason, setReason] = useState<RefusalReason | null>(null);
  const [note, setNote] = useState("");
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let alive = true;
    props.api.receivedInvoice(props.id).then(
      (x) => alive && setI(x),
      (e) => alive && setError(errorMessage(e, "recues")),
    );
    return () => {
      alive = false;
    };
  }, [props.api, props.id, props.refreshKey, reload]);

  useEffect(() => {
    let url: string | null = null;
    let alive = true;
    props.api.receivedInvoicePdf(props.id).then(
      (b) => {
        if (!alive || !b) return;
        url = URL.createObjectURL(b);
        setPdfUrl(url);
      },
      () => undefined,
    );
    return () => {
      alive = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [props.api, props.id]);

  async function unblock() {
    setError(null);
    try {
      await props.api.unblockReceivedStatus(props.id);
      setReload((n) => n + 1);
    } catch (e) {
      setError(errorMessage(e, "recues"));
    }
  }

  function send(body: StatusRequestBody) {
    if (!i) return;
    setForm(null);
    props.onStatus(i, body);
  }

  const action = i && !props.pending ? primaryAction(i.state, i.request?.state ?? null) : null;
  const follow = i ? requestText(i.request) : null;
  const st = i ? stateText(i.state) : null;
  const canRefuse = !!i && action === "VALIDEE";
  const word = i ? documentWord(i.isCreditNote) : "Facture";
  return (
    <StepScreen step={null} title={i ? `${word} ${i.number ?? ""}`.trim() : "Facture reçue"}>
      {error && <Message tone="warning">{error}</Message>}
      {i && (
        <>
          <p className={`text-base font-semibold ${st!.tone === "pending" ? "text-status-pending" : st!.tone === "ok" ? "text-status-success" : "text-text-muted"}`}>{st!.text}</p>
          {pdfUrl &&
            (props.canDownload ? (
              <iframe title="La facture" src={pdfUrl} className="h-96 w-full rounded-xl border border-[var(--border-card)] bg-white" />
            ) : (
              <Button variant="secondary" className="self-start" onClick={() => window.open(pdfUrl, "_blank", "noopener")}>
                Voir la facture
              </Button>
            ))}
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-base">
            <dt className="text-text-muted">Fournisseur</dt>
            <dd className="text-text-primary">{i.sellerName ?? "Inconnu"}</dd>
            {i.number && (
              <>
                <dt className="text-text-muted">Numéro</dt>
                <dd className="text-text-primary">{i.number}</dd>
              </>
            )}
            {i.issueDate && (
              <>
                <dt className="text-text-muted">Date</dt>
                <dd className="amount text-text-primary">{formatIsoDate(i.issueDate)}</dd>
              </>
            )}
            {i.dueDate && (
              <>
                <dt className="text-text-muted">Échéance</dt>
                <dd className="amount text-text-primary">{formatIsoDate(i.dueDate)}</dd>
              </>
            )}
            {i.totalHtCents !== null && (
              <>
                <dt className="text-text-muted">Hors taxes</dt>
                <dd className="amount text-text-primary">{formatCents(i.totalHtCents)}</dd>
              </>
            )}
            {i.vat.map((v) => (
              <div key={v.rateBp} className="contents">
                <dt className="text-text-muted">TVA {formatBasisPoints(v.rateBp)}</dt>
                <dd className="amount text-text-primary">{formatCents(v.vatCents)}</dd>
              </div>
            ))}
            <dt className="font-semibold text-text-primary">Total TTC</dt>
            <dd className="amount font-semibold text-text-primary">{amountText(i)}</dd>
          </dl>
          {i.currency && i.currency !== "EUR" && <Message tone="pending">Facture en {i.currency} : montants à vérifier sur le document.</Message>}
          {i.amountsToCheck && <Message tone="pending">Montants à vérifier : Timbak n'a pas pu tout relire dans cette facture. Fiez-vous au document.</Message>}
          {follow && <Message tone="pending">{follow}</Message>}
          {i.canUnblock && (
            <section aria-label="Envoi à vérifier" className="flex flex-col gap-2">
              <p className="text-base text-text-body">La plateforme officielle ne montre pas cet envoi. Vous pouvez recommencer.</p>
              <Button variant="secondary" className="self-start" onClick={() => void unblock()}>
                Ce n'est pas parti, recommencer
              </Button>
            </section>
          )}
          {props.pending && <Message tone="info">Envoi dans quelques secondes…</Message>}
          {form === "paid" && (
            <Label className="flex flex-col gap-2">
              Date du paiement
              <Input type="date" value={paidOn} max={deviceToday()} onChange={(e) => setPaidOn(e.target.value)} />
            </Label>
          )}
          {form === "refuse" && (
            <fieldset className="flex flex-col gap-2">
              <legend className="text-base font-semibold text-text-primary">Pourquoi refusez-vous cette facture ?</legend>
              {reasonOptions().map((r) => (
                <label key={r.value} className="flex min-h-12 items-center gap-3 text-base text-text-body">
                  <input type="radio" name="motif" value={r.value} checked={reason === r.value} onChange={() => setReason(r.value)} className="size-5" />
                  {r.label}
                </label>
              ))}
              <Label className="flex flex-col gap-2">
                Un mot pour le fournisseur (facultatif)
                <Input value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />
              </Label>
            </fieldset>
          )}
        </>
      )}
      <BottomActions>
        {form === "paid" && (
          <Button disabled={!/^\d{4}-\d{2}-\d{2}$/.test(paidOn)} onClick={() => send({ kind: "PAYEE", paidOn })}>
            Je l'ai payée
          </Button>
        )}
        {form === "refuse" && (
          <Button disabled={!reason} onClick={() => reason && send({ kind: "REFUSEE", reason, ...(note.trim() ? { note: note.trim() } : {}) })}>
            Refuser la facture
          </Button>
        )}
        {form === null && action === "VALIDEE" && <Button onClick={() => send({ kind: "VALIDEE" })}>C'est bon</Button>}
        {form === null && action === "PAYEE" && <Button onClick={() => setForm("paid")}>Je l'ai payée</Button>}
        {form === null && canRefuse && (
          <Button variant="link" onClick={() => setForm("refuse")}>
            Refuser
          </Button>
        )}
        {form !== null ? (
          <Button variant="secondary" onClick={() => setForm(null)}>
            Retour
          </Button>
        ) : (
          <Button variant="secondary" onClick={props.onBack}>
            Retour
          </Button>
        )}
      </BottomActions>
    </StepScreen>
  );
}
