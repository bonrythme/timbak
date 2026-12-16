import { fieldMissionFromCache, summarizeReports, type FieldMissionDTO, type FieldReportDTO } from "@timbak/shared";
import { terrainWhen } from "../planning/planning-text.js";
import { useEffect, useState } from "react";
import { Mark } from "../../components/brand.js";
import { ApiError, errorMessage, type ApiClient } from "../../api/client.js";
import { fieldMissionKey, offlineBanner, readThrough, useRefreshWhenOnline, type OfflineSession } from "../../offline/session.js";
import { CaptureButtons } from "./CaptureButtons.js";
import { earlierLabel, orgDay, sentLabel } from "./terrain-label.js";
import { useOrgTimeZone } from "../../lib/org-time-zone.js";

/*
 * Écran unique du salarié (T3.1, § 4.2) : libellé du métier, titre, lieu, contact (lien d'appel), étapes, consignes,
 * ses envois du jour, puis Photo et Vocal en bas. Textes en #FFFFFF / #E3E3E3 seulement (contraste ≥ 7:1).
 */
export function MissionTerrain(props: { api: ApiClient; offline: OfflineSession; id: string; userName: string; closedNotice: string; onBack: (closed?: boolean) => void; showBack: boolean }) {
  const tz = useOrgTimeZone();
  const [m, setM] = useState<FieldMissionDTO | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [closed, setClosed] = useState(false);
  const [since, setSince] = useState<number | null>(null);
  const refresh = useRefreshWhenOnline(since !== null);

  useEffect(() => {
    let alive = true;
    // T3.2 : sans réseau, la fiche gardée sur le téléphone ; Photo et Vocal restent disponibles.
    readThrough(props.offline, fieldMissionKey(props.id), () => props.api.fieldMission(props.id))
      .then(({ value: x, fetchedAt, fromCache }) => {
        if (!alive) return;
        setSince(fromCache ? fetchedAt : null);
        // T4.1 : une fiche gardée avant la mise à jour n'a pas encore l'heure ni la durée.
        setM(fieldMissionFromCache(x) ?? x);
        if (x.status !== "A_FAIRE" && x.status !== "COMMENCEE") setClosed(true);
      })
      .catch((e) => {
        if (!alive) return;
        if (e instanceof ApiError && e.status === 404) setClosed(true);
        else setError(errorMessage(e));
      });
    return () => {
      alive = false;
    };
  }, [props.api, props.id, refresh]);

  function sent(r: FieldReportDTO) {
    setM((x) => (x ? { ...x, myReports: [r, ...x.myReports.filter((y) => y.id !== r.id)] } : x));
  }

  const today = orgDay(new Date().toISOString(), tz);
  const s = m ? summarizeReports(m.myReports, today, (iso) => orgDay(iso, tz)) : null;
  const earlier = s ? earlierLabel(s.earlier) : null;

  return (
    <main className="terrain-theme mx-auto flex min-h-screen w-full max-w-md flex-col gap-5 bg-chrome-bg p-6 pb-0">
      <div className="flex items-center justify-between">
        <p className="flex items-center gap-2 text-base font-semibold tracking-wide text-text-body">
          <Mark size={20} decorative />
          TIMBAK
        </p>
        <p className="text-base text-text-body">{props.userName}</p>
      </div>
      {since !== null && <p role="status" className="text-base text-text-primary">{offlineBanner(since, tz)}</p>}
      {error && <p role="alert" className="text-base text-text-primary">{error}</p>}
      {closed && (
        <>
          <p role="alert" className="text-xl font-semibold text-text-primary">{props.closedNotice}</p>
          <button type="button" onClick={() => props.onBack(true)} className="min-h-12 rounded-full border border-[#E3E3E3] px-6 text-base font-semibold text-text-primary">
            Retour à la liste
          </button>
        </>
      )}
      {m && !closed && (
        <>
          <section className="flex flex-col gap-2 rounded-[20px] bg-chrome-surface p-5">
            <p className="text-base text-text-body">{m.label}</p>
            <h1 className="text-2xl font-semibold text-text-primary">{m.title}</h1>
            {terrainWhen(m, tz) && <p className="amount text-base font-semibold text-text-primary">{terrainWhen(m, tz)}</p>}
            {m.place && <p className="whitespace-pre-line text-base text-text-body">{m.place}</p>}
            {(m.contactName || m.contactPhone) && (
              <p className="text-base text-text-body">
                {m.contactName}
                {m.contactName && m.contactPhone && " · "}
                {m.contactPhone && (
                  <a href={`tel:${m.contactPhone.replace(/[^0-9+]/g, "")}`} className="font-semibold text-text-primary underline underline-offset-4">
                    {m.contactPhone}
                  </a>
                )}
              </p>
            )}
            {m.steps.length > 0 && (
              <>
                <h2 className="pt-2 text-base font-semibold text-text-primary">Étapes</h2>
                <ul className="list-disc pl-6 text-base text-text-body">
                  {m.steps.map((x, i) => (
                    <li key={i}>{x}</li>
                  ))}
                </ul>
              </>
            )}
            {m.instructions && (
              <p className="whitespace-pre-line pt-2 text-base text-text-body">
                <span className="font-semibold text-text-primary">Consignes : </span>
                {m.instructions}
              </p>
            )}
          </section>
          <section className="flex flex-col gap-1" aria-label="Envoyé aujourd'hui">
            <h2 className="text-base font-semibold text-text-primary">Envoyé aujourd'hui</h2>
            {s && s.today.length === 0 && <p className="text-base text-text-body">Rien pour l'instant.</p>}
            {s && s.today.length > 0 && (
              <ul className="flex flex-wrap gap-x-4 gap-y-1 text-base text-text-body">
                {s.today.map((r) => (
                  <li key={r.id} className="tabular-nums">
                    ✓ {sentLabel(r, tz)}
                  </li>
                ))}
              </ul>
            )}
            {earlier && <p className="text-base text-text-body">{earlier}</p>}
          </section>
          {props.showBack && (
            <button type="button" onClick={() => props.onBack()} className="min-h-12 text-left text-base text-text-body underline underline-offset-4">
              Retour à la liste
            </button>
          )}
          <CaptureButtons offline={props.offline} missionId={m.id} closedNotice={props.closedNotice} offsetMs={props.api.clockOffset} onSent={sent} />
        </>
      )}
    </main>
  );
}
