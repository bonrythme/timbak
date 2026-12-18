import { HomeBackButton } from "../../components/HomeBackButton.js";
import { formatCents, formatIsoDate, type ThresholdsDtoOut } from "@timbak/shared";
import { useEffect, useState } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { Card } from "../../components/shadcn/card.js";
import { BottomActions, Message, StepScreen } from "../onboarding/common.js";
import { gaugeTitle, thresholdSentence, wholeEuros, type Gauge } from "./micro-label.js";
import { MicroNav, type MicroTab } from "./MicroNav.js";

/** Couleur de la jauge : vert doux, ambre dès 80 % ou au-delà du seuil de base, rouge seulement au seuil majoré. */
const TONE: Record<Gauge["level"], { bar: string; text: string }> = {
  OK: { bar: "bg-status-success", text: "text-status-success" },
  PROCHE: { bar: "bg-status-pending", text: "text-status-pending" },
  DEPASSE_BASE: { bar: "bg-status-pending", text: "text-status-pending" },
  DEPASSE_MAJORE: { bar: "bg-status-warning", text: "text-status-warning" },
};

/** Mes seuils (T2.4) : une jauge par limite, le cumul de l'année, la date estimée, ce qui se passe au-delà. */
export function MesSeuils(props: { api: ApiClient; mixed: boolean; sellsGoods: boolean; onConfirmTaxes: () => void; onTab: (t: MicroTab) => void; onBack: () => void }) {
  const [t, setT] = useState<ThresholdsDtoOut | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    props.api.microThresholds().then(
      (x) => alive && setT(x),
      (e) => alive && setError(errorMessage(e, "chiffres")),
    );
    return () => {
      alive = false;
    };
  }, [props.api]);

  const majore = t?.gauges.some((g) => g.level === "DEPASSE_MAJORE") ?? false;
  return (
    <StepScreen step={null} title="Mes seuils">
      <MicroNav current="seuils" onTab={props.onTab} />
      {error && <Message tone="warning">{error}</Message>}
      {t && <p className="text-base text-text-body">Ce que vous avez encaissé en {t.year}, comparé aux limites de l'année.</p>}
      {t && !t.chargesVat && t.lastYearExceeded.some((g) => g.family === "TVA") && (
        <Message tone="pending">En {t.year - 1}, vous avez dépassé le seuil de TVA : vous facturez la TVA depuis le 1er janvier {t.year}.</Message>
      )}
      {t && t.lastYearExceeded.some((g) => g.family === "MICRO") && (
        <Message tone="pending">En {t.year - 1}, vous avez dépassé le plafond de la micro-entreprise. S'il l'est encore en {t.year}, vous en sortirez au 1er janvier {t.year + 1}.</Message>
      )}
      <ul className="flex flex-col gap-3" aria-label="Jauges">
        {(t?.gauges ?? []).map((g) => {
          const tone = TONE[g.level];
          const pct = g.ratioBp === null ? 0 : Math.min(100, Math.floor(g.ratioBp / 100));
          return (
            <li key={`${g.family}-${g.scope}`}>
              <Card className="gap-2 p-4">
                <p className="text-base font-semibold text-text-primary">{gaugeTitle(g, props.mixed)}</p>
                {g.unavailable === null && g.baseLimitCents !== null && (
                  <>
                    <div className="h-3 w-full overflow-hidden rounded-full bg-chrome-hover" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={gaugeTitle(g, props.mixed)}>
                      <div className={`h-full ${tone.bar}`} style={{ width: `${pct}%` }} />
                    </div>
                    <p className="amount text-base text-text-body">
                      {formatCents(g.cumulCents)} sur {wholeEuros(g.baseLimitCents)}
                    </p>
                    {g.estimatedOn && <p className={`text-base ${tone.text}`}>Dépassement estimé vers le <span className="amount">{formatIsoDate(g.estimatedOn)}</span>, au rythme des 3 derniers mois.</p>}
                  </>
                )}
                <p className={`text-base ${g.level === "OK" ? "text-text-body" : tone.text}`}>{thresholdSentence(g, t!.year, t!.chargesVat)}</p>
              </Card>
            </li>
          );
        })}
      </ul>
      {t && !t.chargesVat && props.sellsGoods && (
        <p className="text-base text-text-muted">Pour les ventes de marchandises, le seuil compte légalement à la livraison ou à la facture ; ici, nous suivons ce que vous avez encaissé.</p>
      )}
      <BottomActions>
        {majore && <Button onClick={props.onConfirmTaxes}>Passer à « je facture la TVA »</Button>}
        <HomeBackButton onClick={props.onBack}>
          Retour à l'accueil
        </HomeBackButton>
      </BottomActions>
    </StepScreen>
  );
}
