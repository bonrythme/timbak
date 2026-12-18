import type { AiBudgetDto, HomeCandidate, HomeTarget } from "@timbak/shared";
import { BudgetCard } from "../../components/BudgetCard.js";
import { Card } from "../../components/shadcn/card.js";
import { SecondaryButton } from "../../components/ui.js";

export const HOME_TEXT = {
  hide: "Masquer jusqu'à demain",
  more: (n: number) => (n === 1 ? "Et 1 autre point" : `Et ${n} autres points`),
  allTitle: "Mes points du jour",
  allEmpty: "Rien à signaler aujourd'hui.",
  back: "Retour",
  noticeScheduled: "Message déjà programmé.",
  noticeSent: "Message déjà envoyé aujourd'hui.",
  noticeNoEmail: "Ajoutez l'adresse email du client pour le prévenir.",
  noticeClosed: "C'est déjà terminé ou annulé.",
  noticeNotToday: "Ce n'est plus le jour prévu.",
} as const;

const TONE = {
  warning: { border: "border-status-warning/40", title: "text-status-warning" },
  pending: { border: "border-status-pending/40", title: "text-status-pending" },
  neutral: { border: "", title: "text-text-primary" },
} as const;

/** Une carte de l'accueil : un titre, un texte court, un seul geste, et « Masquer jusqu'à demain » quand c'est permis. */
export function HomeCard(props: { card: HomeCandidate; budget: AiBudgetDto | null; canHide: boolean; onTarget: (t: HomeTarget) => void; onDismissBudget: () => void; onHide: (c: HomeCandidate) => void }) {
  const c = props.card;
  if (c.family === "BUDGET") return props.budget ? <BudgetCard budget={props.budget} onDismiss={props.onDismissBudget} /> : null;
  const tone = TONE[c.tone];
  const action = c.action;
  return (
    <Card className={tone.border}>
      <p className={`text-base font-semibold ${tone.title}`}>
        {c.title.map((p, i) =>
          typeof p === "string" ? (
            p
          ) : "amount" in p ? (
            <span key={i} className="amount">
              {p.amount}
            </span>
          ) : "n" in p ? (
            p.n[1]
          ) : null,
        )}
      </p>
      {c.text && <p className="text-base text-text-body">{c.text}</p>}
      <div data-actions className="flex flex-col gap-2">
      {"to" in action ? <SecondaryButton onClick={() => props.onTarget(action.to)}>{action.label}</SecondaryButton> : <SecondaryButton onClick={props.onDismissBudget}>{action.label}</SecondaryButton>}
      {c.link && (
        <button type="button" onClick={() => props.onTarget(c.link!.to)} data-ui-button className="min-h-12 w-full text-base text-text-body underline-offset-4 hover:underline">
          {c.link.label}
        </button>
      )}
      {props.canHide && c.hideable && (
        <button type="button" onClick={() => props.onHide(c)} data-ui-button className="min-h-12 w-full text-base text-text-body underline-offset-4 hover:underline">
          {HOME_TEXT.hide}
        </button>
      )}
      </div>
    </Card>
  );
}
