import type { ActionList, PendingActionDto } from "@timbak/shared";
import { useEffect, useState } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { Card } from "../../components/shadcn/card.js";
import { Notice, Screen, SecondaryButton } from "../../components/ui.js";

/** Libellé d'une action, tel que le dirigeant le lit (aucun terme technique). */
export function actionLabel(a: PendingActionDto): string {
  return `Email à ${a.payload.toName ?? a.payload.to} — ${a.payload.subject}`;
}

const NOT_SENT: Record<NonNullable<PendingActionDto["outcome"]>, string> = {
  REFUSE: "adresse ou contenu refusé par le service d'envoi",
  ERREUR: "le service d'envoi n'a pas répondu",
  INCERTAIN: "envoi non confirmé, vérifiez avant de renvoyer",
};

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
          <p className="text-base text-text-body">Pas parti : {a.outcome ? NOT_SENT[a.outcome] : NOT_SENT.ERREUR}.</p>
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
        </Card>
      ))}
      <SecondaryButton onClick={props.onBack}>Retour à l'accueil</SecondaryButton>
    </Screen>
  );
}
