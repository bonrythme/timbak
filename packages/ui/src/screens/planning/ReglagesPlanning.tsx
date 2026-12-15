import { DEFAULT_PLANNING_RULES, PLANNING_BUFFER_CHOICES, WEEK_DAYS, type AgendaFeedView, type CalendarSourceView, type PlanningSettings, type TradePack } from "@timbak/shared";
import { useEffect, useState, type FormEvent } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { CheckboxOption } from "../../components/shadcn/checkbox.js";
import { BottomActions, Message, StepScreen } from "../onboarding/common.js";
import { missionTexts } from "../missions/missions-label.js";
import { agendaErrorText, agendaReadLabel, durationText } from "./planning-text.js";

const inputClass = "min-h-12 w-full rounded-[16px] border border-[var(--border-card)] bg-chrome-surface px-4 text-base text-text-primary outline-none focus:border-accent-primary";
const DAY_LABEL: Record<(typeof WEEK_DAYS)[number], string> = { MON: "Lundi", TUE: "Mardi", WED: "Mercredi", THU: "Jeudi", FRI: "Vendredi", SAT: "Samedi", SUN: "Dimanche" };
const DURATIONS = [30, 45, 60, 90, 120, 180, 240, 480];
const section = "flex flex-col gap-3 rounded-[16px] border border-[var(--border-card)] p-4";

/**
 * Réglages du planning (T4.1) : horaires (écrits dans la Mémoire), marge, délai, interventions en même temps, durée,
 * pause ; agendas lus (Google, Outlook) ; lien de mon planning à mettre dans mon agenda. Un seul bouton principal.
 */
export function ReglagesPlanning(props: { api: ApiClient; pack: TradePack | null; onBack: () => void }) {
  const t = missionTexts(props.pack);
  const [s, setS] = useState<PlanningSettings | null>(null);
  const [calendars, setCalendars] = useState<CalendarSourceView[]>([]);
  const [feed, setFeed] = useState<AgendaFeedView | null>(null);
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const [confirm, setConfirm] = useState<{ kind: "remove"; id: string } | { kind: "renew" | "revoke" } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    let alive = true;
    void Promise.all([props.api.planningSettings(), props.api.calendars(), props.api.agendaFeed()]).then(
      ([a, b, c]) => {
        if (!alive) return;
        setS(a);
        setCalendars(b);
        setFeed(c);
      },
      (e: unknown) => alive && setError(errorMessage(e, "planning")),
    );
    const timer = setInterval(() => setNow(new Date()), 30_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [props.api]);

  async function run(fn: () => Promise<void>, done?: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fn();
      if (done) setNotice(done);
    } catch (e) {
      setError(errorMessage(e, "planning"));
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  }
  const reloadCalendars = async () => setCalendars(await props.api.calendars());

  function save(e: FormEvent) {
    e.preventDefault();
    if (!s) return;
    void run(async () => setS(await props.api.savePlanningSettings(s)), "Réglages enregistrés.");
  }
  function addCalendar(e: FormEvent) {
    e.preventDefault();
    void run(async () => {
      await props.api.addCalendar(url.trim(), name.trim() || null);
      setUrl("");
      setName("");
      await reloadCalendars();
      // La première lecture se fait en arrière-plan : on relit la liste un peu plus tard.
      setTimeout(() => void reloadCalendars().catch(() => undefined), 3_000);
    }, "Agenda ajouté. Ses heures occupées apparaissent dans quelques instants.");
  }
  async function copyFeed() {
    if (!feed?.url) return;
    await navigator.clipboard?.writeText(feed.url).then(
      () => setNotice("Lien copié. Dans votre agenda, choisissez d'ajouter un agenda à partir d'un lien, puis collez-le."),
      () => setNotice(feed.url),
    );
  }

  const rules = s?.rules ?? DEFAULT_PLANNING_RULES;
  const setRules = (patch: Partial<PlanningSettings["rules"]>) => s && setS({ ...s, rules: { ...s.rules, ...patch } });
  const field = (text: string, children: React.ReactNode) => (
    <label className="flex flex-col gap-2 text-base text-text-body">
      {text}
      {children}
    </label>
  );

  return (
    <StepScreen step={null} title="Réglages du planning">
      {error && <Message tone="warning">{error}</Message>}
      {notice && <Message tone="info">{notice}</Message>}
      {s && (
        <form id="planning-form" onSubmit={save} className="flex flex-col gap-4">
          <fieldset className={section}>
            <legend className="px-1 text-base font-semibold text-text-primary">Mes horaires</legend>
            <div className="grid grid-cols-2 gap-1">
              {WEEK_DAYS.map((d) => (
                <CheckboxOption key={d} label={DAY_LABEL[d]} checked={s.workDays.includes(d)} onCheckedChange={(v) => setS({ ...s, workDays: v === true ? WEEK_DAYS.filter((x) => x === d || s.workDays.includes(x)) : s.workDays.filter((x) => x !== d) })} />
              ))}
            </div>
            <div className="grid grid-cols-2 gap-3">
              {field("Début", <input type="time" step={900} className={`${inputClass} amount`} value={s.workHours?.start ?? ""} onChange={(e) => setS({ ...s, workHours: e.target.value ? { start: e.target.value, end: s.workHours?.end ?? "17:00" } : null })} />)}
              {field("Fin", <input type="time" step={900} className={`${inputClass} amount`} value={s.workHours?.end ?? ""} onChange={(e) => setS({ ...s, workHours: e.target.value ? { start: s.workHours?.start ?? "08:00", end: e.target.value } : null })} />)}
            </div>
          </fieldset>
          <fieldset className={section}>
            <legend className="px-1 text-base font-semibold text-text-primary">Mes règles</legend>
            {field(
              "Marge entre deux rendez-vous (trajet, rangement)",
              <select className={inputClass} value={rules.bufferMinutes} onChange={(e) => setRules({ bufferMinutes: Number(e.target.value) })}>
                {PLANNING_BUFFER_CHOICES.map((n) => (
                  <option key={n} value={n}>
                    {n === 0 ? "Aucune" : durationText(n)}
                  </option>
                ))}
              </select>,
            )}
            {field(
              "Délai avant un nouveau rendez-vous",
              <select className={inputClass} value={rules.noticeDays} onChange={(e) => setRules({ noticeDays: Number(e.target.value) })}>
                {Array.from({ length: 15 }, (_, n) => (
                  <option key={n} value={n}>
                    {n === 0 ? "Le jour même" : n === 1 ? "1 jour travaillé" : `${n} jours travaillés`}
                  </option>
                ))}
              </select>,
            )}
            {field(
              `${t.plural} en même temps`,
              <select className={inputClass} value={rules.parallelJobs} onChange={(e) => setRules({ parallelJobs: Number(e.target.value) })}>
                {[1, 2, 3, 4, 5].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>,
            )}
            {field(
              "Durée habituelle d'un rendez-vous",
              <select className={inputClass} value={rules.defaultDurationMinutes} onChange={(e) => setRules({ defaultDurationMinutes: Number(e.target.value) })}>
                {[...new Set([...DURATIONS, rules.defaultDurationMinutes])].sort((a, b) => a - b).map((n) => (
                  <option key={n} value={n}>
                    {durationText(n)}
                  </option>
                ))}
              </select>,
            )}
            <CheckboxOption label="Pause de midi" checked={rules.breakStart !== null} onCheckedChange={(v) => setRules(v === true ? { breakStart: "12:00", breakEnd: "13:30" } : { breakStart: null, breakEnd: null })} />
            {rules.breakStart !== null && (
              <div className="grid grid-cols-2 gap-3">
                {field("Début de la pause", <input type="time" step={900} className={`${inputClass} amount`} value={rules.breakStart} onChange={(e) => setRules({ breakStart: e.target.value || "12:00" })} />)}
                {field("Fin de la pause", <input type="time" step={900} className={`${inputClass} amount`} value={rules.breakEnd ?? ""} onChange={(e) => setRules({ breakEnd: e.target.value || "13:30" })} />)}
              </div>
            )}
          </fieldset>
        </form>
      )}

      <section className={section} aria-label="Mes agendas">
        <h2 className="text-base font-semibold text-text-primary">Mes agendas</h2>
        <p className="text-base text-text-body">Timbak lit seulement vos heures occupées (jamais le titre ni le détail), toutes les 15 minutes environ.</p>
        {calendars.map((c) => (
          <div key={c.id} className="flex flex-col gap-1 rounded-[12px] bg-chrome-hover p-3">
            <p className="text-base text-text-primary">{agendaReadLabel(c, now)}</p>
            {agendaErrorText(c.lastError) && <p className="text-base text-status-pending">{agendaErrorText(c.lastError)}</p>}
            {c.truncated && <p className="text-base text-status-pending">Agenda très chargé : seule une partie a été lue.</p>}
            {confirm?.kind === "remove" && confirm.id === c.id ? (
              <div className="flex flex-col gap-2 pt-1">
                <p className="text-base text-text-body">Retirer cet agenda ? Ses heures occupées ne seront plus prises en compte.</p>
                <Button variant="secondary" disabled={busy} onClick={() => void run(async () => { await props.api.removeCalendar(c.id); await reloadCalendars(); }, "Agenda retiré.")}>
                  Oui, retirer
                </Button>
                <Button variant="link" onClick={() => setConfirm(null)}>
                  Garder
                </Button>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2 pt-1">
                <Button variant="secondary" className="w-auto" disabled={busy} onClick={() => void run(async () => { await props.api.refreshCalendar(c.id); setTimeout(() => void reloadCalendars().catch(() => undefined), 3_000); }, "Lecture demandée.")}>
                  Actualiser
                </Button>
                <Button variant="secondary" className="w-auto" disabled={busy} onClick={() => setConfirm({ kind: "remove", id: c.id })}>
                  Retirer
                </Button>
              </div>
            )}
          </div>
        ))}
        {calendars.length < 3 && (
          <form onSubmit={addCalendar} className="flex flex-col gap-3">
            {field("Adresse secrète de votre agenda", <input required type="url" inputMode="url" autoComplete="off" spellCheck={false} className={inputClass} value={url} onChange={(e) => setUrl(e.target.value)} />)}
            {field("Nom (facultatif)", <input maxLength={40} className={inputClass} value={name} placeholder="Agenda Google" onChange={(e) => setName(e.target.value)} />)}
            <Button type="submit" variant="secondary" disabled={busy || url.trim() === ""}>
              Ajouter l'agenda
            </Button>
          </form>
        )}
        <details className="text-base text-text-body">
          <summary className="min-h-12 cursor-pointer py-3 text-accent-primary">Où trouver cette adresse ?</summary>
          <p className="pb-2">
            <strong className="text-text-primary">Google Agenda</strong> (sur ordinateur) : Paramètres → cliquez sur votre agenda → Intégrer l'agenda → copiez « Adresse secrète au format iCal ».
          </p>
          <p>
            <strong className="text-text-primary">Outlook</strong> (sur le web) : Paramètres → Calendrier → Calendriers partagés → Publier un calendrier → choisissez « Peut voir quand je suis occupé » → Publier → copiez le second lien proposé.
          </p>
        </details>
      </section>

      <section className={section} aria-label="Mon planning dans mon agenda">
        <h2 className="text-base font-semibold text-text-primary">Mon planning dans mon agenda</h2>
        <p className="text-base text-text-body">
          Vos {t.plural.toLowerCase()} apparaissent dans votre agenda Google ou Outlook. Par défaut, seuls l'heure et « {t.singular} · Timbak » y figurent.
        </p>
        {feed && !feed.available && <p className="text-base text-text-muted">Pas encore disponible.</p>}
        {feed && feed.available && (
          <>
            {!feed.active && <p className="text-base text-status-pending">Lien coupé : votre agenda ne reçoit plus votre planning.</p>}
            <CheckboxOption label="Afficher le titre de la mission dans mon agenda" checked={feed.showTitles} disabled={busy} onCheckedChange={(v) => void run(async () => setFeed(await props.api.setAgendaFeedTitles(v === true)))} />
            {confirm?.kind === "renew" || confirm?.kind === "revoke" ? (
              <div className="flex flex-col gap-2">
                <p className="text-base text-text-body">L'ancien lien ne marchera plus{confirm.kind === "renew" ? " : il faudra coller le nouveau dans votre agenda" : ""}. Continuer ?</p>
                <Button variant="secondary" disabled={busy} onClick={() => void run(async () => setFeed(await (confirm.kind === "renew" ? props.api.renewAgendaFeed() : props.api.revokeAgendaFeed())), confirm.kind === "renew" ? "Nouveau lien prêt." : "Lien coupé.")}>
                  {confirm.kind === "renew" ? "Oui, nouveau lien" : "Oui, couper le lien"}
                </Button>
                <Button variant="link" onClick={() => setConfirm(null)}>
                  Annuler
                </Button>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                {feed.active && feed.url && (
                  <Button variant="secondary" className="w-auto" onClick={() => void copyFeed()}>
                    Copier le lien
                  </Button>
                )}
                <Button variant="secondary" className="w-auto" disabled={busy} onClick={() => (feed.active ? setConfirm({ kind: "renew" }) : void run(async () => setFeed(await props.api.renewAgendaFeed()), "Nouveau lien prêt."))}>
                  Nouveau lien
                </Button>
                {feed.active && (
                  <Button variant="secondary" className="w-auto" disabled={busy} onClick={() => setConfirm({ kind: "revoke" })}>
                    Couper le lien
                  </Button>
                )}
              </div>
            )}
          </>
        )}
      </section>

      <BottomActions>
        <Button type="submit" form="planning-form" disabled={busy || s === null}>
          Enregistrer
        </Button>
        <Button variant="secondary" onClick={props.onBack}>
          Retour
        </Button>
      </BottomActions>
    </StepScreen>
  );
}
