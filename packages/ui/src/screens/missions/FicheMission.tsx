import { reopenTarget, spokenBy, transcriptLine, type AdminMissionDTO, type AdminReportDTO, type CardPrimary, type MissionStatus, type SuggestionDTO, type TradePack } from "@timbak/shared";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { BandeauAnnuler, type Scheduled } from "../../components/BandeauAnnuler.js";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { offlineBanner, readThrough, useRefreshWhenOnline, type OfflineSession } from "../../offline/session.js";
import { Button } from "../../components/shadcn/button.js";
import { TONE_CLASS } from "../catalog/stock-label.js";
import { BottomActions, Message, StepScreen } from "../onboarding/common.js";
import { Page } from "../../components/Page.js";
import { VoicePlayer } from "../../components/VoicePlayer.js";
import { useLayout } from "../../shell/layout.js";
import { adminWhen } from "../planning/planning-text.js";
import { durationLabel, missionStatusLabel, missionTexts, scheduledLabel } from "./missions-label.js";
import { prefilledQuoteText, suggestionTag, undoLabel } from "./report-text.js";
import { SuggestionCard } from "./SuggestionCard.js";
import { RangerPhoto, type PhotoTarget } from "./RangerPhoto.js";
import { photoTargets } from "../folders/folders-text.js";
import { frTimeIn } from "../quotes/quote-label.js";
import { useOrgTimeZone } from "../../lib/org-time-zone.js";

/** Relecture du fil tant qu'un vocal attend d'être mis par écrit (toutes les 5 s, 10 min au plus). */
const POLL_MS = 5000;
const POLL_MAX = 120;

/** Jour et heure d'une remontée au fuseau de l'entreprise (T4.3 1c), pas de l'ordinateur. */
const dayOf = (iso: string, timeZone: string) => new Intl.DateTimeFormat("fr-FR", { weekday: "long", day: "numeric", month: "long", timeZone }).format(new Date(iso));
const timeOf = (iso: string, timeZone: string) => frTimeIn(iso, timeZone);

/** Vignette ou lecteur d'une remontée : fichier lu avec la session, jamais par une adresse publique. */
function ReportMedia(props: { api: ApiClient; missionId: string; report: AdminReportDTO; big: boolean; onBig: (big: boolean) => void }) {
  const [url, setUrl] = useState<string | null>(null);
  const [gone, setGone] = useState(props.report.purged);
  const big = props.big;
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
  // Vocal effacé à 90 jours avec son texte gardé : la mention vient sous le texte (« Vocal effacé (90 jours), texte gardé »).
  if (gone) return props.report.kind === "VOCAL" && props.report.transcript?.status === "FAITE" ? null : <p className="text-base text-text-muted">Fichier effacé</p>;
  if (!url) return <p className="text-base text-text-muted">Chargement…</p>;
  // T4.4 : lecteur soigné (onde, compteur), durée tirée de la remontée.
  if (props.report.kind === "VOCAL") return <VoicePlayer src={url} label={`Vocal de ${props.report.authorName}`} durationMs={props.report.durationMs} />;
  return (
    <button type="button" onClick={() => props.onBig(!big)} aria-label={big ? "Réduire la photo" : "Agrandir la photo"} className="block w-full">
      <img src={url} alt={`Photo de ${props.report.authorName}`} className={`w-full rounded-[12px] border border-line ${big ? "" : "aspect-[4/3] object-cover"}`} />
    </button>
  );
}

/**
 * Fiche d'une mission (T3.1) : infos, salariés, statut (À faire → Commencé → Terminé, ou Annulé ; Rouvrir) et
 * fil des remontées du plus récent au plus ancien, groupé par jour. Rien n'est modifiable ni supprimable dans le fil.
 */
export function FicheMission(props: {
  api: ApiClient;
  offline?: OfflineSession | null;
  pack: TradePack | null;
  id: string;
  refreshKey: number;
  capture?: (m: AdminMissionDTO) => ReactNode;
  onEdit: (m: AdminMissionDTO) => void;
  onBack: () => void;
  /** T3.2 étape 2 : « Préparer un devis » ouvre la dictée avec ce texte. */
  /** Ouvre la dictée préremplie ; la carte ne passe à « Faite » que si le brouillon est réellement créé. */
  onPrepareQuote?: (text: string, suggestionId: string) => void;
  /** « Voir l'article » d'une carte « Manque : … ». */
  onOpenItem?: (itemId: string) => void;
  /** « Préparer la facture » d'une mission terminée reliée à un devis accepté non facturé. */
  onInvoice?: (quoteId: string) => Promise<void>;
  /** T3.3 étape 2 : ouvrir un dossier administratif pour le client de cette mission. */
  onOpenFolder?: (m: AdminMissionDTO) => void;
}) {
  const tz = useOrgTimeZone();
  const t = missionTexts(props.pack);
  const [m, setM] = useState<AdminMissionDTO | null>(null);
  const [reports, setReports] = useState<AdminReportDTO[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [cachedAt, setCachedAt] = useState<number | null>(null);
  const refresh = useRefreshWhenOnline(cachedAt !== null);
  const [deciding, setDeciding] = useState<string | null>(null);
  const [scheduled, setScheduled] = useState<(Scheduled & { sid: string; to: "COMMENCEE" | "TERMINEE" })[]>([]);
  const latest = useRef(scheduled);
  latest.current = scheduled;
  // Quitter la fiche pendant les 5 s n'annule rien (comme les prises du Mode Terrain) : seul [Annuler] annule.
  const leave = useRef({ api: props.api, id: props.id });
  leave.current = { api: props.api, id: props.id };
  useEffect(
    () => () => {
      for (const j of latest.current) void leave.current.api.applySuggestion(leave.current.id, j.sid, j.to === "TERMINEE" ? "MARQUER_TERMINEE" : "MARQUER_COMMENCEE").catch(() => undefined);
      latest.current = [];
    },
    [],
  );
  const [invoiceable, setInvoiceable] = useState(false);
  const [polls, setPolls] = useState(0);
  const [targets, setTargets] = useState<PhotoTarget[]>([]);
  const [filed, setFiled] = useState(0);
  const [bigPhoto, setBigPhoto] = useState<string | null>(null);
  const [filing, setFiling] = useState<string | null>(null);
  const layout = useLayout();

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

  // Un vocal tout juste reçu est mis par écrit en tâche de fond : le fil est relu jusqu'à ce que ce soit fait.
  const waiting = reports.some((r) => r.transcript?.status === "EN_ATTENTE");
  useEffect(() => {
    if (!waiting || polls >= POLL_MAX) return;
    const t = setTimeout(() => {
      void props.api
        .missionReports(props.id)
        .then((rr) => setReports(rr))
        .catch(() => undefined)
        .finally(() => setPolls((n) => n + 1));
    }, POLL_MS);
    return () => clearTimeout(t);
  }, [waiting, polls, props.api, props.id]);

  // T3.3 PR 2b : pièces du dossier administratif de cette mission où ranger une photo du terrain (aucune : pas de bouton).
  const hasPhoto = reports.some((r) => r.kind === "PHOTO" && !r.purged);
  const missionId = m?.id ?? null;
  useEffect(() => {
    if (!missionId || !hasPhoto || !props.onOpenFolder) return;
    let alive = true;
    props.api
      .folders(false, undefined, missionId)
      .then((list) => Promise.all(list.map((f) => props.api.folder(f.id))))
      .then((full) => alive && setTargets(photoTargets(full)))
      .catch(() => alive && setTargets([]));
    return () => {
      alive = false;
    };
  }, [missionId, hasPhoto, filed, props.api, props.onOpenFolder, props.refreshKey]);

  // Mission terminée reliée à un devis accepté pas encore facturé : lien « Préparer la facture ».
  const quoteId = m?.quoteId ?? null;
  const done = m?.status === "TERMINEE";
  useEffect(() => {
    setInvoiceable(false);
    if (!done || !quoteId || !props.onInvoice) return;
    let alive = true;
    props.api
      .quote(quoteId)
      .then((q) => alive && setInvoiceable(q.status === "ACCEPTE" && q.invoice === null))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [done, quoteId, props.api, props.onInvoice]);

  function setSuggestion(s: SuggestionDTO) {
    setReports((rr) => rr.map((r) => (r.suggestion?.id === s.id ? { ...r, suggestion: s } : r)));
  }

  async function apply(sid: string, action: "MARQUER_TERMINEE" | "MARQUER_COMMENCEE" | "NOTER"): Promise<SuggestionDTO | null> {
    setDeciding(sid);
    setError(null);
    try {
      const r = await props.api.applySuggestion(props.id, sid, action);
      if (r.mission) setM(r.mission);
      setSuggestion(r.suggestion);
      return r.suggestion;
    } catch (e) {
      setError(errorMessage(e, "missions"));
      // Carte déjà traitée ailleurs, ou statut changé entre-temps : on relit le fil.
      props.api.missionReports(props.id).then(setReports, () => undefined);
      return null;
    } finally {
      setDeciding(null);
    }
  }

  async function onPrimary(s: SuggestionDTO, primary: CardPrimary) {
    if (primary === "MARQUER_TERMINEE" || primary === "MARQUER_COMMENCEE") {
      // Bandeau [Annuler] de 5 s (CLAUDE.md § 7) : rien n'est enregistré avant la fin du délai.
      const to = primary === "MARQUER_TERMINEE" ? "TERMINEE" : "COMMENCEE";
      setScheduled((l) => [...l, { id: `carte-${s.id}`, sid: s.id, to, deadline: Date.now() + 5000, label: undoLabel(to, t.feminine) }]);
      return;
    }
    // Suivi T3.2 (Nicolas, 15/12) : la carte reste à valider tant que le brouillon de devis n'est pas créé.
    if (primary === "PREPARER_DEVIS") {
      props.onPrepareQuote?.(prefilledQuoteText(s.summary, m?.clientName ?? null), s.id);
      return;
    }
    const applied = await apply(s.id, "NOTER");
    if (!applied) return;
    if (primary === "VOIR_ARTICLE" && s.catalogItemId) props.onOpenItem?.(s.catalogItemId);
  }

  async function dismiss(sid: string) {
    setDeciding(sid);
    setError(null);
    try {
      setSuggestion(await props.api.dismissSuggestion(props.id, sid));
    } catch (e) {
      setError(errorMessage(e, "missions"));
      props.api.missionReports(props.id).then(setReports, () => undefined);
    } finally {
      setDeciding(null);
    }
  }

  async function retry(reportId: string) {
    setError(null);
    try {
      await props.api.retryTranscript(props.id, reportId);
      setReports((rr) => rr.map((r) => (r.id === reportId && r.transcript ? { ...r, transcript: { status: "EN_ATTENTE", text: null, canRetry: false } } : r)));
      setPolls(0);
    } catch (e) {
      setError(errorMessage(e, "missions"));
      props.api.missionReports(props.id).then(setReports, () => undefined);
    }
  }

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
    const d = dayOf(r.capturedAt, tz);
    const last = days.at(-1);
    if (last && last.day === d) last.items.push(r);
    else days.push({ day: d, items: [r] });
  }
  const e = t.feminine ? "e" : "";

  // Bouton principal d'aujourd'hui (T4.4) : celui qui était déjà en style principal, à la même condition.
  const invoiceNow = invoiceable && !!m.quoteId && !!props.onInvoice;
  const prepareInvoice = () => {
    const q = m.quoteId;
    if (!q || !props.onInvoice) return;
    setBusy(true);
    props.onInvoice(q).catch((e: unknown) => {
      setError(errorMessage(e, "facture"));
      setBusy(false);
    });
  };
  const primary =
    m.status === "A_FAIRE" ? (
      <Button disabled={busy} onClick={() => void go("COMMENCEE")}>
        Marquer commencé{e}
      </Button>
    ) : m.status === "COMMENCEE" ? (
      <Button disabled={busy} onClick={() => void go("TERMINEE")}>
        Marquer terminé{e}
      </Button>
    ) : invoiceNow ? (
      // Mission terminée, devis accepté non facturé : « Préparer la facture » principal, « Rouvrir » secondaire (Nicolas, 15/12).
      <Button disabled={busy} onClick={prepareInvoice}>
        Préparer la facture
      </Button>
    ) : reopen ? (
      <Button disabled={busy} onClick={() => void go(reopen)}>
        Rouvrir
      </Button>
    ) : null;
  // Photos en grille (jusqu'à 3 par ligne sur ordinateur selon la place, 2 sur téléphone) ; vocal, grande photo, photo
  // en cours de rangement et photo avec une carte à décider sur toute la largeur.
  const gridCols = layout === "shell" ? "grid-cols-[repeat(auto-fill,minmax(170px,1fr))]" : "grid-cols-2";
  const fullWidth = (r: AdminReportDTO) =>
    r.kind === "VOCAL" || bigPhoto === r.id || filing === r.id || (r.suggestion?.state === "PROPOSEE" && !scheduled.some((x) => x.sid === r.suggestion?.id));

  return (
    <Page
      title={m.title}
      primary={primary}
      aside={<>
      <p className={`text-base font-semibold ${TONE_CLASS[st.tone]}`}>{st.text}</p>
      <dl className="flex flex-col gap-2 text-base">
        {m.clientName && <Info label="Client" value={m.clientName} />}
        {m.quoteNumber && <Info label="Devis" value={m.quoteNumber} />}
        {m.place && <Info label="Lieu" value={m.place} />}
        {(m.contactName || m.contactPhone) && <Info label="Contact" value={[m.contactName, m.contactPhone].filter(Boolean).join(" · ")} />}
        <Info label="Date prévue" value={scheduledLabel(m.scheduledOn)} />
        {adminWhen(m) && <Info label="Horaire" value={adminWhen(m)!} />}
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
      </>}
      actions={
        <>
          {m.status === "A_FAIRE" && (
            <Button variant="secondary" disabled={busy} onClick={() => void go("TERMINEE")}>
              Marquer terminé{e}
            </Button>
          )}
          {reopen && invoiceNow && (
            <Button variant="secondary" disabled={busy} onClick={() => void go(reopen)}>
              Rouvrir
            </Button>
          )}
          {m.clientId && props.onOpenFolder && (
            <Button variant="secondary" disabled={busy} onClick={() => props.onOpenFolder?.(m)}>
              Ouvrir un dossier administratif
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
        </>
      }
    >
      {error && <Message tone="warning">{error}</Message>}
      {cachedAt !== null && <Message tone="warning">{offlineBanner(cachedAt, tz)}</Message>}
      {cachedAt !== null && <p className="text-base text-text-body">Il faut du réseau pour voir les envois.</p>}
      <section className="flex flex-col gap-3" aria-label="Remontées">
        <h2 className="text-base font-semibold text-text-primary">Remontées</h2>
        {reports.length === 0 && <p className="text-base text-text-muted">Aucune photo ni aucun vocal pour l'instant.</p>}
        {days.map((d) => (
          <div key={d.day} className="flex flex-col gap-2">
            <h3 className="text-base text-text-muted first-letter:uppercase">{d.day}</h3>
            <ul className={`grid ${gridCols} gap-3`}>
              {d.items.map((r) => (
                <li key={r.id} data-report={r.kind} className={`flex min-w-0 flex-col gap-1 rounded-[16px] border border-[var(--border-card)] p-3 ${fullWidth(r) ? "col-span-full" : ""}`}>
                  <span className="text-base text-text-body">
                    {r.kind === "PHOTO" ? "Photo" : <>Vocal <span className="amount">{durationLabel(r.durationMs)}</span></>} · {r.authorName} · <span className="amount">{timeOf(r.capturedAt, tz)}</span>
                  </span>
                  <ReportMedia api={props.api} missionId={m.id} report={r} big={bigPhoto === r.id} onBig={(on) => setBigPhoto(on ? r.id : null)} />
                  {r.kind === "PHOTO" && !r.purged && <RangerPhoto api={props.api} missionId={m.id} reportId={r.id} targets={targets} onFiled={() => setFiled((n) => n + 1)} onOpenChange={(open) => setFiling(open ? r.id : null)} />}
                  <ReportText report={r} onRetry={() => void retry(r.id)} />
                  {r.suggestion && suggestionTag(r.suggestion) && <span className="self-start rounded-full border border-status-success/50 px-3 text-base text-status-success">{suggestionTag(r.suggestion)}</span>}
                  {r.suggestion?.state === "PROPOSEE" && !scheduled.some((x) => x.sid === r.suggestion?.id) && (
                    <SuggestionCard
                      suggestion={r.suggestion}
                      missionStatus={m.status}
                      authorName={r.authorName}
                      feminine={t.feminine}
                      busy={deciding !== null}
                      onPrimary={(p) => r.suggestion && void onPrimary(r.suggestion, p)}
                      onDismiss={() => r.suggestion && void dismiss(r.suggestion.id)}
                    />
                  )}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </section>
      <BandeauAnnuler
        scheduled={scheduled}
        message={null}
        onCancel={(id) => setScheduled((l) => l.filter((x) => x.id !== id))}
        onElapsed={(id) => {
          const job = latest.current.find((x) => x.id === id);
          if (!job) return;
          latest.current = latest.current.filter((x) => x.id !== id);
          setScheduled((l) => l.filter((x) => x.id !== id));
          void apply(job.sid, job.to === "TERMINEE" ? "MARQUER_TERMINEE" : "MARQUER_COMMENCEE");
        }}
      />
    </Page>
  );
}

/** Ce qu'a dit le salarié sous son vocal (jamais le mot technique) ; [Réessayer] une seule fois après un échec. */
function ReportText(props: { report: AdminReportDTO; onRetry: () => void }) {
  const line = transcriptLine(props.report.transcript, props.report.purged);
  if (!line) return null;
  return (
    <div className="flex flex-col gap-1">
      {line.kind === "texte" ? (
        <blockquote className="flex flex-col gap-1 rounded-r-[var(--radius-sm)] border-l-2 border-accent bg-elevated px-4 py-3">
          <p className="text-base text-text-muted">{spokenBy(props.report.authorName).heading}</p>
          <p className="whitespace-pre-line text-base text-text-primary">{line.text}</p>
        </blockquote>
      ) : (
        <p className="text-base text-text-body">{line.text}</p>
      )}
      {"note" in line && line.note && <p className="text-base text-text-muted">{line.note}</p>}
      {line.kind === "echec" && line.retry && (
        <Button variant="secondary" className="self-start" onClick={props.onRetry}>
          Réessayer
        </Button>
      )}
    </div>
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
