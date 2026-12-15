import type { PlanningWeek, TradePack } from "@timbak/shared";
import { useEffect, useState } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { BottomActions, Message, StepScreen } from "../onboarding/common.js";
import { missionTexts } from "../missions/missions-label.js";
import { agendaStaleLabel, dateIn, dayTitle, hourText, nextFreeLabel, shiftDays, timeInput, weekStartOf } from "./planning-text.js";

export interface SlotPick {
  date: string;
  time: string;
  durationMinutes: number;
}

/**
 * Mon planning (T4.1) : la semaine (ordinateur : 7 colonnes ; téléphone : un jour par ligne), missions, heures
 * occupées de l'agenda (« Occupé », sans détail) et créneaux libres. Un créneau libre touché ouvre une nouvelle
 * mission préremplie. Un seul bouton principal : [Nouvelle mission].
 */
export function MonPlanning(props: { api: ApiClient; pack: TradePack | null; onNew: (slot: SlotPick | null) => void; onOpen: (id: string) => void; onSettings: () => void; onBack: () => void }) {
  const t = missionTexts(props.pack);
  const [start, setStart] = useState(() => weekStartOf(dateIn(new Date().toISOString())));
  const [week, setWeek] = useState<PlanningWeek | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setError(null);
    props.api.planningWeek(start).then(
      (w) => alive && setWeek(w),
      (e: unknown) => alive && setError(errorMessage(e, "planning")),
    );
    return () => {
      alive = false;
    };
  }, [props.api, start]);

  const tz = week?.timeZone;
  // Heures entières sur une ligne ; le retour à la ligne se fait au tiret (colonnes étroites sur ordinateur).
  const range = (r: { start: string; end: string }) => (
    <>
      <span className="whitespace-nowrap">{hourText(r.start, tz)}</span> – <span className="whitespace-nowrap">{hourText(r.end, tz)}</span>
    </>
  );
  const minutes = (r: { start: string; end: string }) => Math.round((Date.parse(r.end) - Date.parse(r.start)) / 60_000);

  return (
    <StepScreen step={null} title="Mon planning" wide>
      {error && <Message tone="warning">{error}</Message>}
      {week?.needsHours && (
        <div className="flex flex-col gap-2">
          <Message tone="pending">Indiquez vos jours et vos heures de travail pour voir vos créneaux libres.</Message>
          <Button variant="link" className="w-auto justify-start" onClick={props.onSettings}>
            Régler mes horaires
          </Button>
        </div>
      )}
      {week?.agendaStale && <Message tone="pending">{agendaStaleLabel(week.agendaStale)}</Message>}
      {week && !week.needsHours && <p className="amount text-base font-semibold text-text-primary">{nextFreeLabel(week.nextFree, tz)}</p>}
      <div className="flex items-center justify-between gap-2">
        <Button variant="link" className="w-auto" onClick={() => setStart(shiftDays(start, -7))}>
          ← Semaine précédente
        </Button>
        <Button variant="link" className="w-auto" onClick={() => setStart(shiftDays(start, 7))}>
          Semaine suivante →
        </Button>
      </div>
      <ol className="grid grid-cols-1 gap-2 md:grid-cols-7" aria-label="Semaine" aria-busy={week === null}>
        {(week?.days ?? []).map((d) => (
          <li key={d.date} className="flex flex-col gap-2 rounded-[16px] border border-[var(--border-card)] bg-chrome-surface p-3">
            <h2 className="text-base font-semibold text-text-primary">{dayTitle(d.date)}</h2>
            {d.missions.length === 0 && d.busy.length === 0 && d.free.length === 0 && <p className="text-base text-text-muted">Rien</p>}
            {d.missions.map((m) => (
              <button
                key={`${m.id}-${d.date}`}
                type="button"
                onClick={() => props.onOpen(m.id)}
                className={`flex min-h-12 flex-col rounded-[12px] bg-chrome-hover px-3 py-2 text-left ${m.done ? "opacity-70" : ""}`}
              >
                <span className="amount text-base text-text-body">{m.allDay ? "Toute la journée" : range(m)}</span>
                <span className="text-base font-semibold text-text-primary">{m.title}</span>
                {m.clientName && <span className="text-base text-text-body">{m.clientName}</span>}
              </button>
            ))}
            {d.busy.map((b, i) => (
              <p key={`${b.start}-${i}`} className="amount flex flex-col rounded-[12px] border border-[var(--border-card)] px-3 py-2 text-base text-text-body">
                <span>Occupé</span>
                <span>{range(b)}</span>
              </p>
            ))}
            {d.free.map((f) => (
              <button
                key={f.start}
                type="button"
                onClick={() => props.onNew({ date: d.date, time: timeInput(f.start, tz), durationMinutes: minutes(f) })}
                aria-label={`Libre de ${hourText(f.start, tz)} à ${hourText(f.end, tz)}`}
                className="amount flex min-h-12 flex-col rounded-[12px] border border-dashed border-status-success/60 px-3 py-2 text-left text-base text-status-success hover:bg-chrome-hover"
              >
                <span>Libre</span>
                <span>{range(f)}</span>
              </button>
            ))}
          </li>
        ))}
      </ol>
      <BottomActions>
        <Button onClick={() => props.onNew(null)}>{t.create}</Button>
        <Button variant="secondary" onClick={props.onSettings}>
          Réglages du planning
        </Button>
        <Button variant="secondary" onClick={props.onBack}>
          Retour
        </Button>
      </BottomActions>
    </StepScreen>
  );
}
