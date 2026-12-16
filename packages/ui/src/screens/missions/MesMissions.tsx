import type { AdminMissionDTO, TradePack } from "@timbak/shared";
import { useEffect, useState } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { offlineBanner, readThrough, useRefreshWhenOnline, type OfflineSession } from "../../offline/session.js";
import { Button } from "../../components/shadcn/button.js";
import { TONE_CLASS } from "../catalog/stock-label.js";
import { BottomActions, Message, StepScreen } from "../onboarding/common.js";
import { Page } from "../../components/Page.js";
import { frDate } from "../quotes/quote-label.js";
import { missionStatusLabel, missionTexts, reportCountLabel } from "./missions-label.js";
import { useOrgTimeZone } from "../../lib/org-time-zone.js";

/** Mes chantiers (T3.1) : En cours / Terminés, un seul bouton principal « Nouveau chantier ». */
export function MesMissions(props: { api: ApiClient; offline?: OfflineSession | null; pack: TradePack | null; refreshKey: number; onOpen: (id: string) => void; onCreate: () => void; onBack: () => void }) {
  const tz = useOrgTimeZone();
  const t = missionTexts(props.pack);
  const [state, setState] = useState<"OPEN" | "CLOSED">("OPEN");
  const [rows, setRows] = useState<AdminMissionDTO[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cachedAt, setCachedAt] = useState<number | null>(null);
  const refresh = useRefreshWhenOnline(cachedAt !== null);

  useEffect(() => {
    let alive = true;
    setRows(null);
    setError(null);
    // T3.2 (§ 5 bis) : sans réseau, la dernière liste gardée sur l'appareil.
    readThrough(props.offline ?? null, `missions:${state}`, () => props.api.missions(state))
      .then((r) => {
        if (!alive) return;
        setRows(r.value);
        setCachedAt(r.fromCache ? r.fetchedAt : null);
      })
      .catch((e) => alive && setError(errorMessage(e, "missions")));
    return () => {
      alive = false;
    };
  }, [props.api, props.offline, state, props.refreshKey, refresh]);

  const tab = (s: "OPEN" | "CLOSED", label: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={state === s}
      onClick={() => setState(s)}
      className={`min-h-12 flex-1 rounded-full px-4 text-base ${state === s ? "bg-chrome-hover font-semibold text-text-primary" : "text-text-body"}`}
    >
      {label}
    </button>
  );

  return (
    <Page
      title={t.list}
      primary={
          <Button onClick={props.onCreate}>{t.create}</Button>
      }
      actions={
        <>
          <Button variant="secondary" onClick={props.onBack}>
            Retour
          </Button>
        </>
      }
    >
      {cachedAt !== null && <Message tone="warning">{offlineBanner(cachedAt, tz)}</Message>}
      <div role="tablist" className="flex gap-2">
        {tab("OPEN", "En cours")}
        {tab("CLOSED", t.feminine ? "Terminées" : "Terminés")}
      </div>
      {error && <Message tone="warning">{error}</Message>}
      {rows !== null && rows.length === 0 && <p className="text-base text-text-body">{state === "OPEN" ? t.none : `${t.feminine ? "Aucune" : "Aucun"} ${t.singular.toLowerCase()} ${t.feminine ? "terminée" : "terminé"}.`}</p>}
      <ul className="flex flex-col gap-2" aria-label={t.list}>
        {(rows ?? []).map((m) => {
          const st = missionStatusLabel(m.status, props.pack);
          const who = m.assignees.map((a) => a.name).join(", ");
          return (
            <li key={m.id}>
              <button type="button" onClick={() => props.onOpen(m.id)} className="flex min-h-12 w-full flex-col gap-1 rounded-[16px] border border-[var(--border-card)] bg-chrome-surface px-4 py-3 text-left hover:bg-chrome-hover">
                <span className="flex w-full items-baseline justify-between gap-3">
                  <span className="text-base font-semibold text-text-primary">{m.title}</span>
                  <span className={`whitespace-nowrap text-base ${TONE_CLASS[st.tone]}`}>{st.text}</span>
                </span>
                <span className="text-base text-text-body">{[m.clientName, m.scheduledOn ? `Prévu le ${frDate(m.scheduledOn)}` : null].filter(Boolean).join(" · ") || "Sans date"}</span>
                <span className="text-base text-text-muted">{[who || "Personne d'assigné", reportCountLabel(m.reportCount)].join(" · ")}</span>
                {m.toReview && <span className="text-base font-semibold text-status-pending">À regarder</span>}
              </button>
            </li>
          );
        })}
      </ul>
    </Page>
  );
}
