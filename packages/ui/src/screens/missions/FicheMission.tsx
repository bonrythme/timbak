import { reopenTarget, type AdminMissionDTO, type AdminReportDTO, type MissionStatus, type TradePack } from "@timbak/shared";
import { useEffect, useState, type ReactNode } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { offlineBanner, readThrough, useRefreshWhenOnline, type OfflineSession } from "../../offline/session.js";
import { Button } from "../../components/shadcn/button.js";
import { TONE_CLASS } from "../catalog/stock-label.js";
import { BottomActions, Message, StepScreen } from "../onboarding/common.js";
import { durationLabel, missionStatusLabel, missionTexts, scheduledLabel } from "./missions-label.js";

const dayOf = (iso: string) => new Date(iso).toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" });
const timeOf = (iso: string) => new Date(iso).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });

/** Vignette ou lecteur d'une remontée : fichier lu avec la session, jamais par une adresse publique. */
function ReportMedia(props: { api: ApiClient; missionId: string; report: AdminReportDTO }) {
  const [url, setUrl] = useState<string | null>(null);
  const [gone, setGone] = useState(props.report.purged);
  const [big, setBig] = useState(false);
  useEffect(() => {
    if (props.report.purged) return;
    let alive = true;
    let made: string | null = null;
    props.api
      .reportContent(props.missionId, props.report.id)
      .then((b) => {
        if (!alive) return;
        if (!b) return setGone(true);
        made = URL.createObjectURL(b);
        setUrl(made);
      })
      .catch(() => alive && setGone(true));
    return () => {
      alive = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [props.api, props.missionId, props.report.id, props.report.purged]);
  if (gone) return <p className="text-base text-text-muted">Fichier effacé</p>;
  if (!url) return <p className="text-base text-text-muted">Chargement…</p>;
  if (props.report.kind === "VOCAL") return <audio controls src={url} className="w-full" aria-label={`Vocal de ${props.report.authorName}`} />;
  return (
    <button type="button" onClick={() => setBig(!big)} aria-label={big ? "Réduire la photo" : "Agrandir la photo"} className="block">
      <img src={url} alt={`Photo de ${props.report.authorName}`} className={big ? "w-full rounded-[12px]" : "h-28 w-28 rounded-[12px] object-cover"} />
    </button>
  );
}

/**
 * Fiche d'une mission (T3.1) : infos, salariés, statut (À faire → Commencé → Terminé, ou Annulé ; Rouvrir) et
 * fil des remontées du plus récent au plus ancien, groupé par jour. Rien n'est modifiable ni supprimable dans le fil.
 */
export function FicheMission(props: { api: ApiClient; offline?: OfflineSession | null; pack: TradePack | null; id: string; refreshKey: number; capture?: (m: AdminMissionDTO) => ReactNode; onEdit: (m: AdminMissionDTO) => void; onBack: () => void }) {
  const t = missionTexts(props.pack);
  const [m, setM] = useState<AdminMissionDTO | null>(null);
  const [reports, setReports] = useState<AdminReportDTO[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [cachedAt, setCachedAt] = useState<number | null>(null);
  const refresh = useRefreshWhenOnline(cachedAt !== null);

  useEffect(() => {
    let alive = true;
    // T3.2 (§ 5 bis) : la fiche est gardée sur l'appareil ; le fil des envois demande le réseau.
    Promise.all([readThrough(props.offline ?? null, `mission:${props.id}`, () => props.api.mission(props.id)), props.api.missionReports(props.id).catch(() => null)])
      .then(([mm, rr]) => {
        if (!alive) return;
        setM(mm.value);
        setCachedAt(mm.fromCache ? mm.fetchedAt : null);
        setReports(rr ?? []);
      })
      .catch((e) => alive && setError(errorMessage(e, "missions")));
    return () => {
      alive = false;
    };
  }, [props.api, props.offline, props.id, props.refreshKey, refresh]);

  async function go(to: MissionStatus) {
    setBusy(true);
    setError(null);
    try {
      setM(await props.api.missionStatus(props.id, to));
      setConfirmCancel(false);
    } catch (e) {
      setError(errorMessage(e, "missions"));
    } finally {
      setBusy(false);
    }
  }

  if (!m)
    return (
      <StepScreen step={null} title={t.singular}>
        {error ? <Message tone="warning">{error}</Message> : <p className="text-base text-text-muted">Chargement…</p>}
        <BottomActions>
          <Button variant="secondary" onClick={props.onBack}>
            Retour
          </Button>
        </BottomActions>
      </StepScreen>
    );

  const st = missionStatusLabel(m.status, props.pack);
  const open = m.status === "A_FAIRE" || m.status === "COMMENCEE";
  const reopen = reopenTarget(m);
  const days: { day: string; items: AdminReportDTO[] }[] = [];
  for (const r of reports) {
    const d = dayOf(r.capturedAt);
    const last = days.at(-1);
    if (last && last.day === d) last.items.push(r);
    else days.push({ day: d, items: [r] });
  }
  const e = t.feminine ? "e" : "";

  return (
    <StepScreen step={null} title={m.title}>
      {cachedAt !== null && <Message tone="warning">{offlineBanner(cachedAt)}</Message>}
      {cachedAt !== null && <p className="text-base text-text-body">Il faut du réseau pour voir les envois.</p>}
      <p className={`text-base font-semibold ${TONE_CLASS[st.tone]}`}>{st.text}</p>
      <dl className="flex flex-col gap-2 text-base">
        {m.clientName && <Info label="Client" value={m.clientName} />}
        {m.quoteNumber && <Info label="Devis" value={m.quoteNumber} />}
        {m.place && <Info label="Lieu" value={m.place} />}
        {(m.contactName || m.contactPhone) && <Info label="Contact" value={[m.contactName, m.contactPhone].filter(Boolean).join(" · ")} />}
        <Info label="Date prévue" value={scheduledLabel(m.scheduledOn)} />
        <Info label="Salariés" value={m.assignees.map((a) => a.name).join(", ") || "Personne d'assigné"} />
      </dl>
      {m.steps.length > 0 && (
        <section className="flex flex-col gap-1">
          <h2 className="text-base font-semibold text-text-primary">Étapes</h2>
          <ul className="list-disc pl-6 text-base text-text-body">
            {m.steps.map((s, i) => (
              <li key={i}>{s}</li>
            ))}
          </ul>
        </section>
      )}
      {m.instructions && <Info label="Consignes" value={m.instructions} />}
      {open && props.capture?.(m)}
      <section className="flex flex-col gap-3" aria-label="Remontées">
        <h2 className="text-base font-semibold text-text-primary">Remontées</h2>
        {reports.length === 0 && <p className="text-base text-text-muted">Aucune photo ni aucun vocal pour l'instant.</p>}
        {days.map((d) => (
          <div key={d.day} className="flex flex-col gap-2">
            <h3 className="text-base text-text-muted first-letter:uppercase">{d.day}</h3>
            <ul className="flex flex-col gap-3">
              {d.items.map((r) => (
                <li key={r.id} className="flex flex-col gap-1 rounded-[16px] border border-[var(--border-card)] p-3">
                  <span className="text-base text-text-body">
                    {r.kind === "PHOTO" ? "Photo" : <>Vocal <span className="amount">{durationLabel(r.durationMs)}</span></>} · {r.authorName} · <span className="amount">{timeOf(r.capturedAt)}</span>
                  </span>
                  <ReportMedia api={props.api} missionId={m.id} report={r} />
                </li>
              ))}
            </ul>
          </div>
        ))}
      </section>
      {error && <Message tone="warning">{error}</Message>}
      <BottomActions>
        {m.status === "A_FAIRE" && (
          <Button disabled={busy} onClick={() => void go("COMMENCEE")}>
            Marquer commencé{e}
          </Button>
        )}
        {m.status === "COMMENCEE" && (
          <Button disabled={busy} onClick={() => void go("TERMINEE")}>
            Marquer terminé{e}
          </Button>
        )}
        {m.status === "A_FAIRE" && (
          <Button variant="secondary" disabled={busy} onClick={() => void go("TERMINEE")}>
            Marquer terminé{e}
          </Button>
        )}
        {reopen && (
          <Button disabled={busy} onClick={() => void go(reopen)}>
            Rouvrir
          </Button>
        )}
        {open && (
          <Button variant="secondary" onClick={() => props.onEdit(m)}>
            Modifier
          </Button>
        )}
        {open && !confirmCancel && (
          <Button variant="link" disabled={busy} onClick={() => setConfirmCancel(true)}>
            Annuler {t.feminine ? "cette" : "ce"} {t.singular.toLowerCase()}
          </Button>
        )}
        {confirmCancel && (
          <>
            <p className="text-base text-text-body">Les salariés ne pourront plus rien y envoyer. Vous pourrez {t.feminine ? "la" : "le"} rouvrir.</p>
            <Button variant="secondary" disabled={busy} onClick={() => void go("ANNULEE")}>
              Oui, annuler
            </Button>
            <Button variant="link" onClick={() => setConfirmCancel(false)}>
              Non, garder
            </Button>
          </>
        )}
        <Button variant="secondary" onClick={props.onBack}>
          Retour à {t.list.toLowerCase()}
        </Button>
      </BottomActions>
    </StepScreen>
  );
}

function Info({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col">
      <dt className="text-base text-text-muted">{label}</dt>
      <dd className="whitespace-pre-line text-base text-text-primary">{value}</dd>
    </div>
  );
}
