import { conservationLineText, keepAdvice, purgeDayText, type ConservationLine, type ConservationNoticeDto, type TradePack } from "@timbak/shared";
import { useEffect, useState } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { BottomActions, Message, StepScreen } from "../onboarding/common.js";

export const A_EFFACER_TEXT = {
  title: "Ce qui sera effacé",
  intro: "Ces fichiers anciens arrivent au bout de leur durée de conservation. Vos factures, avoirs et devis signés ne sont jamais effacés.",
  none: "Rien ne sera effacé prochainement.",
  back: "Retour",
} as const;

/** Écran « Ce qui sera effacé » (T4.3 1b, ADR-048) : une ligne par élément, avec sa date ; ouvre la fiche. */
export function AEffacer(props: { api: ApiClient; pack: TradePack | null; onOpen: (line: ConservationLine) => void; onBack: () => void }) {
  const [notices, setNotices] = useState<ConservationNoticeDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    props.api.conservation().then(
      (n) => alive && setNotices(n),
      (e: unknown) => alive && setError(errorMessage(e)),
    );
    return () => {
      alive = false;
    };
  }, [props.api]);

  const rows = (notices ?? []).flatMap((n) => n.lines.map((l) => ({ n, l })));
  return (
    <StepScreen step={null} title={A_EFFACER_TEXT.title}>
      {error && <Message tone="warning">{error}</Message>}
      {notices !== null && rows.length === 0 && <p className="text-base text-text-body">{A_EFFACER_TEXT.none}</p>}
      {rows.length > 0 && (
        <>
          <p className="text-base text-text-body">{A_EFFACER_TEXT.intro}</p>
          <ul className="flex flex-col gap-2">
            {rows.map(({ n, l }) => (
              <li key={`${n.id}|${l.kind}|${l.id}`}>
                <button type="button" onClick={() => props.onOpen(l)} className="flex min-h-12 w-full flex-col gap-1 rounded-[16px] border border-[var(--border-card)] bg-chrome-surface px-4 py-3 text-left hover:bg-chrome-hover">
                  <span className="text-base font-semibold text-text-primary">{conservationLineText(l, props.pack)}</span>
                  <span className="text-base text-status-pending">Effacement {purgeDayText(n.purgeOn)}</span>
                </button>
              </li>
            ))}
          </ul>
          <p className="text-base text-text-muted">{keepAdvice(rows.map((r) => r.l), props.pack)}</p>
        </>
      )}
      <BottomActions>
        <Button variant="secondary" onClick={props.onBack}>
          {A_EFFACER_TEXT.back}
        </Button>
      </BottomActions>
    </StepScreen>
  );
}
