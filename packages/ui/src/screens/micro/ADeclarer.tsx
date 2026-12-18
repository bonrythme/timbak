import { HomeBackButton } from "../../components/HomeBackButton.js";
import { formatCents, formatIsoDate, type DeclarationDtoOut } from "@timbak/shared";
import { useEffect, useState } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { Card } from "../../components/shadcn/card.js";
import { BottomActions, Message, StepScreen } from "../onboarding/common.js";
import { activityLabel, contributionLabel, dueLabel, euros, periodLabel } from "./micro-label.js";
import { MicroNav, type MicroTab } from "./MicroNav.js";

/**
 * À déclarer (T2.4) : le chiffre d'affaires de la période à recopier sur le site de l'URSSAF (arrondi à l'euro), le
 * détail des cotisations et l'échéance. « J'ai déclaré » note seulement la date et les montants : rien ne part.
 */
export function ADeclarer(props: {
  api: ApiClient;
  refreshKey: number;
  periodStart: string | null;
  /** « J'ai déclaré » en délai [Annuler] pour cette période. */
  pendingStart: string | null;
  onDeclare: (d: DeclarationDtoOut) => void;
  onOpen: (periodStart: string | null) => void;
  onConfirmTaxes: () => void;
  onTab: (t: MicroTab) => void;
  onBack: () => void;
}) {
  const [d, setD] = useState<DeclarationDtoOut | null>(null);
  const [error, setError] = useState<{ text: string; taxes: boolean } | null>(null);

  useEffect(() => {
    let alive = true;
    props.api.microDeclaration(props.periodStart ?? undefined).then(
      (x) => {
        if (!alive) return;
        setD(x);
        setError(null);
      },
      (e) => alive && setError({ text: errorMessage(e, "chiffres"), taxes: e?.code === "REGLAGES_INCOMPLETS" }),
    );
    return () => {
      alive = false;
    };
  }, [props.api, props.refreshKey, props.periodStart]);

  const f = d && !("error" in d.figures) ? d.figures : null;
  const shown = d?.declared?.figures ?? f;
  const pending = d !== null && props.pendingStart === d.period.start;
  return (
    <StepScreen step={null} title="À déclarer">
      <MicroNav current="declarer" onTab={props.onTab} />
      {error && <Message tone="warning">{error.text}</Message>}
      {error?.taxes && <Button onClick={props.onConfirmTaxes}>Compléter mes taux</Button>}
      {d && (
        <>
          <p className="text-base text-text-body">
            <span className="font-semibold text-text-primary">{periodLabel(d.period)}</span> · à déclarer <span className="amount">{dueLabel(d.period.dueOn)}</span>
          </p>
          {d.undeclared.filter((p) => p.start !== d.period.start).length > 0 && (
            <Card className="gap-2 border-status-pending/40 p-4">
              <p className="text-base font-semibold text-status-pending">Périodes pas encore notées comme déclarées</p>
              {d.undeclared
                .filter((p) => p.start !== d.period.start)
                .map((p) => (
                  <Button key={p.start} variant="link" className="self-start px-0" onClick={() => props.onOpen(p.start)}>
                    {periodLabel(p)} ({dueLabel(p.dueOn)})
                  </Button>
                ))}
            </Card>
          )}
          {"error" in d.figures && !d.declared && (
            <>
              <Message tone="warning">Un taux manque pour le {formatIsoDate(d.figures.date)} : vérifiez vos taux.</Message>
              <Button variant="secondary" onClick={props.onConfirmTaxes}>
                Vérifier mes taux
              </Button>
            </>
          )}
          {shown && (
            <section aria-label="Montants à déclarer" className="flex flex-col gap-3">
              {shown.caByActivity.map((a) => (
                <Card key={a.activity} className="gap-1 p-4">
                  <p className="text-base text-text-body">{activityLabel(a.activity)} : à recopier</p>
                  <p className="amount text-2xl font-semibold text-text-primary">{euros(a.roundedEuros)}</p>
                  <p className="amount text-base text-text-muted">Montant exact du livre : {formatCents(a.exactCents)}</p>
                </Card>
              ))}
              <ul className="flex flex-col gap-1" aria-label="Détail">
                {shown.contributions.map((c) => (
                  <li key={`${c.kind}-${c.activity}-${c.rateBp}`} className="flex justify-between gap-3 text-base text-text-body">
                    <span>{contributionLabel(c.kind)}</span>
                    <span className="amount whitespace-nowrap">{euros(c.roundedEuros)}</span>
                  </li>
                ))}
                <li className="flex justify-between gap-3 text-base font-semibold text-text-primary">
                  <span>Total à payer (environ)</span>
                  <span className="amount whitespace-nowrap">{euros(shown.totalEuros)}</span>
                </li>
              </ul>
              <p className="text-base text-text-muted">L'URSSAF calcule elle-même le montant exact à partir de ce que vous déclarez.</p>
            </section>
          )}
          {d.firstDelay && <Message tone="info">Première année : votre première déclaration se fait au plus tôt 90 jours après le début de votre activité.</Message>}
          {d.declared && d.changedSinceDeclared && (
            <Message tone="pending">
              Votre livre a changé depuis cette déclaration
              {f && (
                <>
                  {" "}
                  : chiffre d'affaires maintenant <span className="amount">{euros(f.caByActivity.reduce((t, a) => t + a.roundedEuros, 0))}</span>, déclaré{" "}
                  <span className="amount">{euros(d.declared.figures.caByActivity.reduce((t, a) => t + a.roundedEuros, 0))}</span>
                </>
              )}
              . Corrigez votre déclaration sur le site de l'URSSAF si besoin.
            </Message>
          )}
          {d.declared && (
            <p role="status" className="text-base text-status-success">
              Noté comme déclaré le <span className="amount">{formatIsoDate(d.declared.declaredOn)}</span>.
            </p>
          )}
          {!d.ended && !d.declared && <p className="text-base text-text-muted">Vous pourrez déclarer cette période une fois qu'elle sera terminée.</p>}
        </>
      )}
      <BottomActions>
        {d && d.ended && !d.declared && f && (
          <Button disabled={pending} onClick={() => props.onDeclare(d)}>
            {pending ? "Enregistrement…" : "J'ai déclaré"}
          </Button>
        )}
        {props.periodStart !== null && (
          <Button variant="secondary" onClick={() => props.onOpen(null)}>
            Période en cours
          </Button>
        )}
        <HomeBackButton onClick={props.onBack}>
          Retour à l'accueil
        </HomeBackButton>
      </BottomActions>
    </StepScreen>
  );
}
