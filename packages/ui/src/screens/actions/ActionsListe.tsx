import { HomeBackButton } from "../../components/HomeBackButton.js";
import { formatCents, invoiceAttachmentName, LINK_MARK, quoteAttachmentName, type ActionList, type PendingActionDto } from "@timbak/shared";
import { useEffect, useState } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { Card } from "../../components/shadcn/card.js";
import { Notice, Screen, SecondaryButton } from "../../components/ui.js";
import { reminderRetryText } from "../invoices/reminder-label.js";
import { failedMessage } from "./failed-message.js";

/** Libellé d'une action, tel que le dirigeant le lit (aucun terme technique). */
export function actionLabel(a: PendingActionDto): string {
  if (a.kind === "QUOTE_EMAIL") return `Devis ${a.payload.quoteNumber} à ${a.payload.toName ?? a.payload.to} — ${formatCents(a.payload.totalTtcCents)} TTC`;
  if (a.kind === "INVOICE_EMAIL")
    return `${a.payload.invoiceNumber.startsWith("A-") ? "Avoir" : "Facture"} ${a.payload.invoiceNumber} à ${a.payload.toName ?? a.payload.to} — ${formatCents(a.payload.totalTtcCents)} TTC`;
  if (a.kind === "INVOICE_REMINDER")
    return `Relance ${a.payload.step}/3 · Facture ${a.payload.invoiceNumber} à ${a.payload.toName ?? a.payload.to} — ${formatCents(a.payload.balanceCents)} restant`;
  if (a.kind === "DOCUMENT_EMAIL") return `Document signé à ${a.payload.toName ?? a.payload.to} — ${a.payload.fileName}`;
  if (a.kind === "REQUEST_REPLY") return `Réponse à ${a.payload.toName ?? a.payload.to} — ${a.payload.subject}`;
  if (a.kind === "DEPOT_EMAIL") return `${a.payload.variant === "RELANCE" ? "Rappel des pièces" : "Lien de dépôt"} à ${a.payload.toName ?? a.payload.to} — ${a.payload.subject}`;
  return `Email à ${a.payload.toName ?? a.payload.to} — ${a.payload.subject}`;
}

/** Texte exact qui partira : pour un lien de dépôt, le repère est remplacé par l'adresse du lien (ADR-042). */
export function shownText(a: PendingActionDto): string {
  return a.kind === "DEPOT_EMAIL" && a.linkUrl ? a.payload.text.replace(LINK_MARK, a.linkUrl) : a.payload.text;
}

/** Liste « À valider » : les actions en délai d'annulation sont dans le bandeau, pas ici. */
export function ActionsListe(props: { api: ApiClient; refreshKey: number; onOpen: (id: string) => void; onBack: () => void }) {
  const [list, setList] = useState<ActionList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [again, setAgain] = useState(0);

  useEffect(() => {
    let alive = true;
    props.api.actions().then(
      (l) => alive && setList(l),
      (e: unknown) => alive && setError(errorMessage(e)),
    );
    return () => {
      alive = false;
    };
  }, [props.api, props.refreshKey, again]);

  const toApprove = list?.toApprove.filter((a) => a.status === "PENDING_APPROVAL") ?? [];
  return (
    <Screen title="À valider">
      <p className="text-base text-text-muted">Rien ne part sans votre accord.</p>
      {error && <Notice tone="warning">{error}</Notice>}
      {list && toApprove.length === 0 && <p className="text-base text-text-body">Rien à valider pour l'instant.</p>}
      {toApprove.map((a) => (
        <button
          key={a.id}
          type="button"
          onClick={() => props.onOpen(a.id)}
          className="min-h-12 w-full rounded-[16px] border border-status-pending/40 bg-chrome-surface px-4 py-3 text-left text-base text-text-primary hover:bg-chrome-hover"
        >
          {actionLabel(a)}
        </button>
      ))}
      {list?.failed.map((a) => (
        <Card key={a.id} className="border-[var(--border-card)]">
          <p className="text-base text-text-primary">{actionLabel(a)}</p>
          <p className="text-base text-text-body">{failedMessage(a.outcome)}</p>
          {a.kind === "QUOTE_EMAIL" ? (
            <p className="text-base text-text-muted">
              Pièce jointe : {quoteAttachmentName(a.payload.quoteNumber)}. Pour réessayer, ouvrez le devis et choisissez « Envoyer au client ».
            </p>
          ) : a.kind === "INVOICE_EMAIL" ? (
            <p className="text-base text-text-muted">
              Pièce jointe : {invoiceAttachmentName(a.payload.invoiceNumber)}. Pour réessayer, ouvrez la facture et choisissez « Envoyer au client ».
            </p>
          ) : a.kind === "DOCUMENT_EMAIL" ? (
            <p className="text-base text-text-muted">Pièce jointe : {a.payload.fileName}. Pour réessayer, ouvrez le document et choisissez « Envoyer ».</p>
          ) : a.kind === "DEPOT_EMAIL" ? (
            <p className="text-base text-text-muted">Pour réessayer, ouvrez le dossier et choisissez « Envoyer le lien ».</p>
          ) : a.kind === "REQUEST_REPLY" ? (
            <p className="text-base text-text-muted">Pour réessayer, ouvrez la demande et choisissez « Répondre au client ».</p>
          ) : a.kind === "INVOICE_REMINDER" ? (
            <p className="text-base text-text-muted">{reminderRetryText(a.outcome)}</p>
          ) : (
          <SecondaryButton
            onClick={() =>
              void props.api.prepareAgain(a.id).then(
                () => setAgain((n) => n + 1),
                (e: unknown) => setError(errorMessage(e)),
              )
            }
          >
            Préparer à nouveau
          </SecondaryButton>
          )}
        </Card>
      ))}
      <HomeBackButton onClick={props.onBack}>Retour à l'accueil</HomeBackButton>
    </Screen>
  );
}
