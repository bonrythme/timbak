import { formatCents, invoiceAttachmentName, quoteAttachmentName, slotText, type PendingActionDto, type RequestReplyProposal } from "@timbak/shared";
import { useEffect, useState } from "react";
import { ApiError, errorMessage, type ApiClient } from "../../api/client.js";
import { Notice, PrimaryButton, Screen, SecondaryButton } from "../../components/ui.js";
import { shownText } from "./ActionsListe.js";

/** Message simple selon le refus du serveur. */
function approveError(e: unknown): string {
  if (e instanceof ApiError && e.code === "CONTENU_MODIFIE") return "Ce texte a changé, relisez-le.";
  if (e instanceof ApiError && e.code === "ENVOI_INDISPONIBLE") return "Impossible pour l'instant, réessayez.";
  if (e instanceof ApiError && e.code === "DEJA_TRAITEE") return "Cette action a déjà été traitée.";
  if (e instanceof ApiError && e.code === "CRENEAU_PRIS") return "Ce créneau vient d'être pris.";
  return errorMessage(e);
}

/**
 * « Vérifier avant envoi » : tout ce qui va partir, en clair (destinataire, objet, texte exact).
 * Le texte est affiché comme du texte, jamais interprété.
 */
export function VerifierAvantEnvoi(props: {
  api: ApiClient;
  id: string;
  onApproved: (action: PendingActionDto) => void;
  onAdjust: (action: PendingActionDto) => void;
  /** Réponse à une demande dont le créneau vient d'être pris : nouvelle proposition, à relire avant « À valider ». */
  onNextSlot?: (requestId: string, proposal: RequestReplyProposal, notice: string) => void;
  onDone: () => void;
}) {
  const [action, setAction] = useState<PendingActionDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const [slotTaken, setSlotTaken] = useState(false);

  useEffect(() => {
    let alive = true;
    props.api.action(props.id).then(
      (a) => alive && setAction(a),
      (e: unknown) => alive && setError(errorMessage(e)),
    );
    return () => {
      alive = false;
    };
  }, [props.api, props.id, reload]);

  async function approve() {
    if (!action) return;
    setBusy(true);
    setError(null);
    try {
      await props.api.approveAction(action.id, action.payloadSha256);
      props.onApproved(action);
    } catch (e) {
      setError(approveError(e));
      if (e instanceof ApiError && e.code === "CONTENU_MODIFIE") setReload((n) => n + 1);
      if (e instanceof ApiError && e.code === "CRENEAU_PRIS") setSlotTaken(true);
    } finally {
      setBusy(false);
    }
  }

  async function nextSlot() {
    if (action?.kind !== "REQUEST_REPLY") return;
    setBusy(true);
    setError(null);
    try {
      const p = await props.api.requestReplyNext(action.payload.requestId, action.id);
      const s = p.slot ? slotText({ date: p.slot.date, debut: p.slot.debut, fin: p.slot.fin, ...(p.slot.jours ? { jours: p.slot.jours } : {}) }) : null;
      props.onNextSlot?.(action.payload.requestId, p, s ? `Nouveau créneau proposé : ${s}. Relisez le texte.` : "Plus de créneau libre dans les 4 prochains mois. Relisez le texte.");
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function reject() {
    if (!action) return;
    try {
      await props.api.rejectAction(action.id);
      props.onDone();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  // Lien de dépôt plus valable (révoqué, renouvelé, expiré) : rien à valider, le dossier propose un nouveau lien.
  const expired = action?.kind === "DEPOT_EMAIL" && !action.linkUrl;
  return (
    <Screen title="Vérifier avant envoi">
      {error && <Notice tone="warning">{error}</Notice>}
      {action && (
        <>
          <dl className="flex flex-col gap-2 text-base">
            <div className="flex flex-wrap gap-2">
              <dt className="text-text-muted">Pour :</dt>
              <dd className="break-all text-text-primary">
                {action.payload.toName ? `${action.payload.toName} — ` : ""}
                {action.payload.to}
              </dd>
            </div>
            <div className="flex flex-wrap gap-2">
              <dt className="text-text-muted">Objet :</dt>
              <dd className="text-text-primary">{action.payload.subject}</dd>
            </div>
            {(action.kind === "QUOTE_EMAIL" || action.kind === "INVOICE_EMAIL") && (
              <>
                <div className="flex flex-wrap gap-2">
                  <dt className="text-text-muted">Pièce jointe :</dt>
                  <dd className="break-all text-text-primary">
                    {action.kind === "QUOTE_EMAIL" ? quoteAttachmentName(action.payload.quoteNumber) : invoiceAttachmentName(action.payload.invoiceNumber)}
                  </dd>
                </div>
                <div className="flex flex-wrap gap-2">
                  <dt className="text-text-muted">Montant :</dt>
                  <dd className="amount text-text-primary">{formatCents(action.payload.totalTtcCents)} TTC</dd>
                </div>
              </>
            )}
            {action.kind === "DOCUMENT_EMAIL" && (
              <div className="flex flex-wrap gap-2">
                <dt className="text-text-muted">Pièce jointe :</dt>
                <dd className="break-all text-text-primary">{action.payload.fileName}</dd>
              </div>
            )}
            {action.kind === "REQUEST_REPLY" && action.payload.slot && (
              <div className="flex flex-wrap gap-2">
                <dt className="text-text-muted">Créneau proposé :</dt>
                <dd className="amount text-text-primary">
                  {slotText({ date: action.payload.slot.date, debut: action.payload.slot.debut, fin: action.payload.slot.fin, ...(action.payload.slot.jours ? { jours: action.payload.slot.jours } : {}) })}
                </dd>
              </div>
            )}
            {action.kind === "INVOICE_REMINDER" && (
              <>
                <div className="flex flex-wrap gap-2">
                  <dt className="text-text-muted">Pièce jointe :</dt>
                  <dd className="break-all text-text-primary">{invoiceAttachmentName(action.payload.invoiceNumber)}</dd>
                </div>
                <div className="flex flex-wrap gap-2">
                  <dt className="text-text-muted">Reste à payer :</dt>
                  <dd className="amount text-text-primary">{formatCents(action.payload.balanceCents)}</dd>
                </div>
              </>
            )}
          </dl>
          {expired && <Notice tone="warning">Ce lien n'est plus valable : créez un nouveau lien depuis le dossier.</Notice>}
          <p className="whitespace-pre-wrap break-words rounded-[16px] border border-[var(--border-card)] bg-chrome-surface p-4 text-base text-text-primary">
            {shownText(action)}
          </p>
          {/* Bouton principal au-dessus d'[Ignorer], comme ailleurs dans l'appli (retouche de Nicolas, 16/12). */}
          {slotTaken && action.kind === "REQUEST_REPLY" ? (
            <PrimaryButton type="button" disabled={busy} onClick={() => void nextSlot()}>
              Proposer le créneau suivant
            </PrimaryButton>
          ) : (
            !expired && (
              <PrimaryButton type="button" disabled={busy} onClick={() => void approve()}>
                Valider et envoyer
              </PrimaryButton>
            )
          )}
          <div className="flex gap-3">
            {(action.kind === "EMAIL" || action.kind === "INVOICE_REMINDER" || (action.kind === "DEPOT_EMAIL" && !expired)) && <SecondaryButton onClick={() => props.onAdjust(action)}>Ajuster</SecondaryButton>}
            <SecondaryButton onClick={() => void reject()}>Ignorer</SecondaryButton>
          </div>
        </>
      )}
      <SecondaryButton onClick={props.onDone}>Retour</SecondaryButton>
    </Screen>
  );
}
