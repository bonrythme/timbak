import { formatCents, formatQuantity, percentLabel, type AcceptResultDto, type QuoteDetailDto } from "@timbak/shared";
import { useState } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { TONE_CLASS } from "../catalog/stock-label.js";
import { Page } from "../../components/Page.js";
import { Message } from "../onboarding/common.js";
import { frDate, frDateIn, frTimeIn, quoteStateLabel } from "./quote-label.js";
import { QuoteBody } from "./QuoteBody.js";
import { depositStateLabel } from "../invoices/invoice-label.js";
import { useOrgTimeZone } from "../../lib/org-time-zone.js";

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
  /** Devis accepté : demander un acompte (T2.3 étape 2). */
  onDeposit?: (q: QuoteDetailDto) => Promise<void>;
  onOpenInvoice?: (invoiceId: string) => void;
  /** Devis accepté : préparer une mission (T3.1), libellé au métier (« Créer le chantier »). */
  onMission?: (q: QuoteDetailDto) => Promise<void>;
  missionLabel?: string;
  /** Dossier administratif ouvert à l'accord (T3.3) : l'ouvrir. */
  onOpenFolder?: (folderId: string) => void;
  onBack: () => void;
  backLabel?: string | undefined;
}) {
  const tz = useOrgTimeZone();
  const q = props.quote;
  const [confirm, setConfirm] = useState<Confirm>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const state = quoteStateLabel(q.displayState, q.validUntil);
  const waiting = q.status === "SIGNE";
  const sendable = q.status === "SIGNE" || q.status === "ACCEPTE";
  // Devis accepté pas encore facturé : « Facturer ce devis » devient l'action principale (T2.3).
  const toInvoice = q.status === "ACCEPTE" && q.invoice === null && props.onInvoice !== undefined;
  // Acomptes (T2.3 étape 2) : émis et pas annulés. Avec un acompte émis, l'action principale devient « Facturer le
  // solde » ; sans acompte émis, « Demander l'acompte de 30 % » l'est si le devis en prévoit un (conception §5).
  const liveDeposits = q.deposits.filter((d) => d.state !== "BROUILLON" && d.state !== "ANNULEE_PAR_AVOIR");
  const canDeposit = toInvoice && props.onDeposit !== undefined;
  const depositFirst = canDeposit && liveDeposits.length === 0 && q.depositBp !== null;

  async function invoice(kind: "invoice" | "deposit" = "invoice") {
    const run = kind === "deposit" ? props.onDeposit : props.onInvoice;
    if (!run) return;
    setBusy(true);
    setError(null);
    try {
      await run(q);
    } catch (e) {
      setError(errorMessage(e, "facture"));
      setBusy(false);
    }
  }

  async function mission() {
    if (!props.onMission) return;
    setBusy(true);
    setError(null);
    try {
      await props.onMission(q);
    } catch (e) {
      setError(errorMessage(e, "missions"));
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
  // Bouton principal d'aujourd'hui (T4.4) : celui qui était déjà en style principal, à la même condition.
  const sendIsPrimary = sendable && !props.sendPending && !(toInvoice || q.invoice);
  const primary = depositFirst ? (
    <Button disabled={busy} onClick={() => void invoice("deposit")}>
      Demander l'acompte de {percentLabel(q.depositBp!)}
    </Button>
  ) : toInvoice ? (
    <Button disabled={busy} onClick={() => void invoice()}>
      {liveDeposits.length > 0 ? "Facturer le solde" : "Facturer ce devis"}
    </Button>
  ) : sendIsPrimary ? (
    <Button disabled={busy} onClick={() => props.onSend(q)}>
      Envoyer au client
    </Button>
  ) : null;
  return (
    <Page
      title={`Devis ${q.number ?? ""}`}
      primary={primary}
      aside={
        <>
          <div className="flex flex-col gap-1">
            {q.signedAt && (
              <p className="amount text-base text-text-body">
                Signé le {frDateIn(q.signedAt, tz)}
                {q.validUntil ? ` · valable jusqu'au ${frDate(q.validUntil)}` : ""}
              </p>
            )}
            <p className={`text-base font-semibold ${TONE_CLASS[state.tone]}`}>{props.acceptPending ? "Accord en cours d'enregistrement…" : state.text}</p>
            {props.sendPending ? (
              <p className="text-base text-status-pending">Envoi au client en cours…</p>
            ) : (
              q.lastEmail && (
                <p className="amount text-base text-status-success">
                  Envoyé le {frDateIn(q.lastEmail.at, tz)} à {frTimeIn(q.lastEmail.at, tz)} à {q.lastEmail.to}
                </p>
              )
            )}
          </div>
          {q.invoice && (
            <Button variant="link" className="w-auto justify-start" onClick={() => props.onOpenInvoice?.(q.invoice!.id)}>
              {q.invoice.number ? `Facturé : ${q.invoice.number}` : "Facture en brouillon : la reprendre"}
            </Button>
          )}
          {q.deposits.length > 0 && (
            <section aria-label="Acomptes" className="flex flex-col gap-1">
              {q.deposits.map((d) => {
                const s = depositStateLabel(d.state);
                return (
                  <Button key={d.id} variant="link" className="amount w-auto justify-start" onClick={() => props.onOpenInvoice?.(d.id)}>
                    {d.number ? `Acompte ${d.number} · ${formatCents(d.totalTtcCents ?? 0)} · ` : "Acompte en brouillon : le reprendre"}
                    {d.number && <span className={TONE_CLASS[s.tone]}>{s.text}</span>}
                  </Button>
                );
              })}
            </section>
          )}
          {r && !r.alreadyAccepted && (
            <section aria-label="Stock" className="flex flex-col gap-1 rounded-[16px] border border-[var(--border-card)] p-4">
              <p className="text-base font-semibold text-status-success">Devis accepté.</p>
              {r.reserved.length > 0 && <p className="amount text-base text-text-body">Stock réservé : {r.reserved.map((x) => `${x.label} × ${formatQuantity(x.qtyMilli, x.unit)}`).join(", ")}.</p>}
              {r.toOrder.map((x) => (
                <p key={x.label} className="amount text-base font-semibold text-status-pending">
                  À commander : {x.label} × {formatQuantity(x.missingMilli, x.unit)}
                </p>
              ))}
              {r.folderId && (
                <p className="text-base text-text-body">
                  Dossier administratif ouvert.{" "}
                  {props.onOpenFolder && (
                    <Button variant="link" onClick={() => props.onOpenFolder?.(r.folderId!)}>
                      Voir le dossier
                    </Button>
                  )}
                </p>
              )}
            </section>
          )}
        </>
      }
      actions={
        <>
          {toInvoice && depositFirst && (
            <Button variant="link" disabled={busy} onClick={() => void invoice()}>
              {liveDeposits.length > 0 ? "Facturer le solde" : "Facturer ce devis"}
            </Button>
          )}
          {canDeposit && !depositFirst && (
            <Button variant="link" disabled={busy} onClick={() => void invoice("deposit")}>
              {liveDeposits.length > 0 ? "Demander un autre acompte" : "Demander un acompte"}
            </Button>
          )}
          {sendable && !props.sendPending && !sendIsPrimary && (
            <Button variant="secondary" disabled={busy} onClick={() => props.onSend(q)}>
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
          {q.status === "ACCEPTE" && props.onMission && (
            <Button variant="secondary" disabled={busy} onClick={() => void mission()}>
              {props.missionLabel ?? "Créer la mission"}
            </Button>
          )}
          {q.status === "ACCEPTE" && !q.invoice && liveDeposits.length === 0 && (
            <Button variant="link" disabled={busy} onClick={() => setConfirm("cancel")}>
              Annuler ce devis
            </Button>
          )}
          <Button variant="secondary" onClick={props.onBack}>
            {props.backLabel ?? "Retour à mes devis"}
          </Button>
        </>
      }
      notice={
        confirm && (
          <section aria-label="Confirmation" className="flex flex-col gap-2 rounded-[16px] border border-status-pending/40 p-4">
            <p className="text-base text-text-body">{confirm === "accept-expired" ? `Ce devis a expiré le ${q.validUntil ? frDate(q.validUntil) : ""}. L'accepter quand même ?` : CONFIRM_TEXT[confirm].text}</p>
            <Button variant="secondary" onClick={() => void confirmed(confirm)} disabled={busy}>
              {CONFIRM_TEXT[confirm].yes}
            </Button>
            <Button variant="link" onClick={() => setConfirm(null)}>
              Non
            </Button>
          </section>
        )
      }
    >
      {error && <Message tone="warning">{error}</Message>}
      {q.status === "REMPLACE" && <p className="text-base text-text-muted">Ce devis a été remplacé par une version corrigée.</p>}
      <QuoteBody q={q} />
    </Page>
  );
}
