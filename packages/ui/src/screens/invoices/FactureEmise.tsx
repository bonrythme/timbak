import { formatCents, type InvoiceDetailDto } from "@timbak/shared";
import { useState } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { TONE_CLASS } from "../catalog/stock-label.js";
import { BottomActions, Message, StepScreen } from "../onboarding/common.js";
import { frDate, frDateParis, frTimeParis } from "../quotes/quote-label.js";
import { InvoiceBody } from "./FactureApercu.js";
import { invoiceLabel, PAYMENT_METHOD_LABELS } from "./invoice-label.js";

/**
 * Facture ou avoir émis (T2.3) : ne se modifie plus. Envoyer au client (principal), télécharger, noter un paiement,
 * faire un avoir, corriger. Historique en bas : envoi, paiements, avoirs.
 */
export function FactureEmise(props: {
  api: ApiClient;
  invoice: InvoiceDetailDto;
  canDownload: boolean;
  /** Une action sur cette pièce attend la fin de son bandeau de 5 s (envoi, paiement, avoir, correction). */
  pending: string | null;
  onSend: (i: InvoiceDetailDto) => void;
  onPaid: (i: InvoiceDetailDto) => void;
  onCredit: (i: InvoiceDetailDto) => void;
  onCorrect: (i: InvoiceDetailDto) => void;
  onOpen: (id: string) => void;
  onChanged: (i: InvoiceDetailDto, message: string) => void;
  onBack: () => void;
}) {
  const i = props.invoice;
  const [confirm, setConfirm] = useState<{ kind: "correct" } | { kind: "cancel-payment"; paymentId: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isInvoice = i.kind === "FACTURE";
  const label = invoiceLabel({ kind: i.kind, status: i.status, state: i.state, dueOn: i.dueOn, paidOn: i.payments.filter((p) => !p.cancelled).at(-1)?.paidOn ?? null, creditedInvoiceNumber: i.creditedInvoice?.number ?? null, cancelledBy: i.creditNotes.at(-1)?.number ?? null });
  const creditable = isInvoice && i.lines.some((l) => (l.creditableQtyMilli ?? 0) > 0);
  const word = isInvoice ? "Facture" : "Avoir";

  async function download() {
    setError(null);
    try {
      const pdf = await props.api.invoicePdf(i.id);
      if (!pdf) return setError("Le PDF de cette pièce est introuvable.");
      const url = URL.createObjectURL(new Blob([pdf], { type: "application/pdf" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `${i.number ?? "facture"}.pdf`;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (e) {
      setError(errorMessage(e, "facture"));
    }
  }

  async function cancelPayment(paymentId: string) {
    setConfirm(null);
    setBusy(true);
    setError(null);
    try {
      props.onChanged(await props.api.cancelPayment(i.id, paymentId), "Paiement annulé : une ligne d'annulation a été ajoutée.");
    } catch (e) {
      setError(errorMessage(e, "facture"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <StepScreen step={null} title={`${word} ${i.number ?? ""}`}>
      <div className="flex flex-col gap-1">
        <p className="amount text-base text-text-body">
          {word} émis{isInvoice ? "e" : ""} le {i.issuedOn ? frDate(i.issuedOn) : ""}
          {isInvoice && i.dueOn ? ` · À payer avant le ${frDate(i.dueOn)}` : ""}
        </p>
        <p className={`amount text-base font-semibold ${TONE_CLASS[label.tone]}`}>{props.pending ?? label.text}</p>
        {isInvoice && i.balanceCents !== 0 && i.state !== "ANNULEE_PAR_AVOIR" && (
          <p className="amount text-base text-text-body">
            {i.balanceCents > 0 ? `Reste à payer : ${formatCents(i.balanceCents)}` : `Trop payé : ${formatCents(-i.balanceCents)}`}
          </p>
        )}
        {i.creditedInvoice && (
          <Button variant="link" className="w-auto justify-start" onClick={() => props.onOpen(i.creditedInvoice!.id)}>
            Se rapporte à la facture {i.creditedInvoice.number}
          </Button>
        )}
        {i.correctsInvoice && <p className="amount text-base text-text-muted">Remplace la facture {i.correctsInvoice.number}.</p>}
      </div>
      {error && <Message tone="warning">{error}</Message>}
      <InvoiceBody i={i} />

      <section aria-label="Historique" className="flex flex-col gap-2 rounded-[16px] border border-[var(--border-card)] p-4">
        <p className="text-base font-semibold text-text-primary">Historique</p>
        {i.lastEmail ? (
          <p className="amount text-base text-status-success">
            Envoyé{isInvoice ? "e" : ""} le {frDateParis(i.lastEmail.at)} à {frTimeParis(i.lastEmail.at)} à {i.lastEmail.to}
          </p>
        ) : (
          <p className="text-base text-text-muted">Pas encore envoyé{isInvoice ? "e" : ""} au client.</p>
        )}
        {i.payments.map((p) => (
          <div key={p.id} className="flex flex-col gap-1">
            <p className={`amount text-base ${p.cancelled ? "text-text-muted line-through" : "text-text-body"}`}>
              Payé le {frDate(p.paidOn)} · {PAYMENT_METHOD_LABELS[p.method]} · {formatCents(p.amountCents)}
              {p.note ? ` · ${p.note}` : ""}
            </p>
            {p.cancelled ? (
              <p className="text-base text-text-muted">Paiement annulé.</p>
            ) : (
              <Button variant="link" className="w-auto justify-start" disabled={busy} onClick={() => setConfirm({ kind: "cancel-payment", paymentId: p.id })}>
                Annuler ce paiement
              </Button>
            )}
          </div>
        ))}
        {i.creditNotes.map((c) => (
          <Button key={c.id} variant="link" className="w-auto justify-start" onClick={() => props.onOpen(c.id)}>
            Avoir {c.number} du {frDate(c.issuedOn)} · {formatCents(-c.totalTtcCents)}
          </Button>
        ))}
      </section>

      {confirm && (
        <section aria-label="Confirmation" className="flex flex-col gap-2 rounded-[16px] border border-status-pending/40 p-4">
          <p className="text-base text-text-body">
            {confirm.kind === "correct"
              ? `Timbak va émettre un avoir qui annule ${i.number}, puis ouvrir une copie en brouillon à corriger. Les paiements déjà notés passeront sur la nouvelle facture quand vous l'émettrez.`
              : "Annuler ce paiement ? Une ligne d'annulation s'ajoute ; rien n'est effacé."}
          </p>
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => {
              if (confirm.kind === "correct") {
                setConfirm(null);
                props.onCorrect(i);
              } else void cancelPayment(confirm.paymentId);
            }}
          >
            {confirm.kind === "correct" ? "Oui, corriger" : "Oui, annuler ce paiement"}
          </Button>
          <Button variant="link" onClick={() => setConfirm(null)}>
            Non
          </Button>
        </section>
      )}

      <BottomActions>
        {i.hasPdf && !props.pending && (
          <Button disabled={busy} onClick={() => props.onSend(i)}>
            Envoyer au client
          </Button>
        )}
        {props.canDownload && i.hasPdf && (
          <Button variant="secondary" onClick={() => void download()}>
            Télécharger le PDF
          </Button>
        )}
        {isInvoice && i.balanceCents > 0 && !props.pending && (
          <Button variant="secondary" disabled={busy} onClick={() => props.onPaid(i)}>
            Le client a payé
          </Button>
        )}
        {creditable && !props.pending && (
          <>
            <Button variant="link" disabled={busy} onClick={() => props.onCredit(i)}>
              Faire un avoir
            </Button>
            <Button variant="link" disabled={busy} onClick={() => setConfirm({ kind: "correct" })}>
              Corriger cette facture
            </Button>
          </>
        )}
        <Button variant="secondary" onClick={props.onBack}>
          Retour à mes factures
        </Button>
      </BottomActions>
    </StepScreen>
  );
}
