import { Card } from "../../components/shadcn/card.js";
import { SecondaryButton } from "../../components/ui.js";

export const CALM_TEXT = {
  title: "Tout est à jour.",
  requests: (n: number) => (n === 0 ? "Aucune nouvelle demande de client." : n === 1 ? "1 nouvelle demande de client." : `${n} nouvelles demandes de client.`),
  invoices: (ok: boolean) => (ok ? "Aucune facture à reprendre." : "Une facture est à reprendre."),
  actions: (n: number) => (n === 0 ? "Rien n'attend votre accord." : n === 1 ? "1 envoi attend votre accord." : `${n} envois attendent votre accord.`),
  quick: "Pour continuer",
  hidden: "Vos points du jour sont masqués jusqu'à demain.",
  seeHidden: "Voir mes points du jour",
} as const;

function Line(props: { ok: boolean; text: string }) {
  return (
    <li className="flex items-center gap-3 text-base text-text-body">
      <span aria-hidden className={`inline-block size-2 shrink-0 rounded-full ${props.ok ? "bg-status-success" : "bg-status-pending"}`} />
      {props.text}
    </li>
  );
}

/**
 * Accueil sans aucun point du jour, sur ordinateur large (pilotes, 18/12) : un résumé sobre et vrai (chiffres déjà
 * connus de l'écran, rien de deviné) et quelques raccourcis légers. Aucun appel au serveur en plus.
 */
export function CalmHome(props: { newRequests: number; actionsToApprove: number; invoicesOk: boolean; onNewQuote?: (() => void) | undefined; onDictateQuote?: (() => void) | undefined; onNewClient?: (() => void) | undefined }) {
  // Des créations, pas les écrans déjà dans la barre (pas de doublon de navigation).
  const quick = [
    props.onNewQuote && { label: "Nouveau devis", go: props.onNewQuote },
    props.onDictateQuote && { label: "Dicter un devis", go: props.onDictateQuote },
    props.onNewClient && { label: "Nouveau client", go: props.onNewClient },
  ].filter((x): x is { label: string; go: () => void } => Boolean(x));
  const allOk = props.newRequests === 0 && props.invoicesOk && props.actionsToApprove === 0;
  return (
    <section data-calm-home aria-label="Résumé du jour" className="flex flex-col gap-6">
      <Card>
        {allOk && <p className="text-base font-semibold text-text-primary">{CALM_TEXT.title}</p>}
        <ul className="flex flex-col gap-2">
          <Line ok={props.newRequests === 0} text={CALM_TEXT.requests(props.newRequests)} />
          <Line ok={props.invoicesOk} text={CALM_TEXT.invoices(props.invoicesOk)} />
          <Line ok={props.actionsToApprove === 0} text={CALM_TEXT.actions(props.actionsToApprove)} />
        </ul>
      </Card>
      {quick.length > 0 && (
        <div className="flex flex-col gap-3">
          <p className="text-base text-text-muted">{CALM_TEXT.quick}</p>
          <div data-actions className="flex flex-col gap-2">
            {quick.map((q) => (
              <SecondaryButton key={q.label} onClick={q.go}>
                {q.label}
              </SecondaryButton>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
