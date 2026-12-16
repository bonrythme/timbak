import type { AdminMissionDTO, ClientDto, MissionDraft, MissionInput, TeamMember, TradePack } from "@timbak/shared";
import { useEffect, useState, type FormEvent } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { CheckboxOption } from "../../components/shadcn/checkbox.js";
import { BottomActions, Message, StepScreen } from "../onboarding/common.js";
import { durationText } from "../planning/planning-text.js";
import { missionTexts } from "./missions-label.js";

const inputClass = "min-h-12 w-full rounded-[16px] border border-[var(--border-card)] bg-chrome-surface px-4 text-base text-text-primary outline-none focus:border-accent-primary";
const areaClass = "w-full rounded-[16px] border border-[var(--border-card)] bg-chrome-surface p-4 text-base text-text-primary outline-none focus:border-accent-primary";
const MAX_STEPS = 12;
const DURATIONS = [15, 30, 45, 60, 90, 120, 180, 240, 300, 360, 480];

function clientAddress(c: ClientDto): string {
  const street = [c.addressLine1, c.addressLine2].filter(Boolean).join(", ");
  const town = [c.postalCode, c.city].filter(Boolean).join(" ");
  return [street, town].filter(Boolean).join(", ");
}

/**
 * Créer ou modifier une mission (T3.1) : titre, client, lieu, contact, date, étapes, consignes, salariés.
 * Prérempli depuis un devis accepté (libellés des lignes, jamais de prix) ou depuis la mission à modifier.
 */
export function NouvelleMission(props: {
  api: ApiClient;
  pack: TradePack | null;
  draft?: MissionDraft | null;
  mission?: AdminMissionDTO | null;
  /** Créneau libre touché dans « Mon planning » (T4.1) : date, heure et durée préremplies. */
  slot?: { date: string; time: string; durationMinutes: number } | null;
  onSaved: (id: string) => void;
  onBack: () => void;
}) {
  const t = missionTexts(props.pack);
  const src = props.mission ?? props.draft ?? null;
  const [title, setTitle] = useState(src?.title ?? "");
  const [clientId, setClientId] = useState<string | null>(src?.clientId ?? null);
  const [place, setPlace] = useState(src?.place ?? "");
  const [contactName, setContactName] = useState(src?.contactName ?? "");
  const [contactPhone, setContactPhone] = useState(src?.contactPhone ?? "");
  const [scheduledOn, setScheduledOn] = useState(props.mission?.scheduledOn ?? props.slot?.date ?? "");
  const [startTime, setStartTime] = useState(props.mission?.startTime ?? props.slot?.time ?? "");
  const [duration, setDuration] = useState<number>(props.mission?.durationMinutes ?? props.slot?.durationMinutes ?? 60);
  const [endsOn, setEndsOn] = useState(props.mission?.endsOn ?? "");
  const [steps, setSteps] = useState<string[]>(src?.steps.length ? src.steps : [""]);
  const [instructions, setInstructions] = useState(props.mission?.instructions ?? "");
  const [assignees, setAssignees] = useState<string[]>(props.mission?.assignees.map((a) => a.id) ?? []);
  const [clients, setClients] = useState<ClientDto[]>([]);
  const [team, setTeam] = useState<TeamMember[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    void Promise.all([props.api.clients().catch(() => []), props.api.team().catch(() => [])]).then(([c, m]) => {
      if (!alive) return;
      setClients(c);
      setTeam(m.filter((x) => x.role === "FIELD" && x.status === "ACTIVE"));
    });
    return () => {
      alive = false;
    };
  }, [props.api]);

  function pickClient(id: string | null) {
    setClientId(id);
    const c = clients.find((x) => x.id === id);
    if (!c) return;
    // Lieu et contact préremplis depuis le client, modifiables.
    if (!place.trim()) setPlace(clientAddress(c));
    if (!contactName.trim()) setContactName(c.name);
    if (!contactPhone.trim() && c.phone) setContactPhone(c.phone);
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    const input: MissionInput = {
      title: title.trim(),
      clientId,
      quoteId: props.mission?.quoteId ?? props.draft?.quoteId ?? null,
      place: place.trim() || null,
      contactName: contactName.trim() || null,
      contactPhone: contactPhone.trim() || null,
      scheduledOn: scheduledOn || null,
      // T4.1 : heure et durée, ou plusieurs jours (dernier jour) quand il n'y a pas d'heure.
      startTime: scheduledOn && startTime ? startTime : null,
      durationMinutes: scheduledOn && startTime ? duration : null,
      endsOn: scheduledOn && !startTime && endsOn && endsOn !== scheduledOn ? endsOn : null,
      steps: steps.map((s) => s.trim()).filter(Boolean),
      instructions: instructions.trim() || null,
      assignees,
    };
    setBusy(true);
    setError(null);
    try {
      const id = props.mission ? (await props.api.updateMission(props.mission.id, input)).id : (await props.api.createMission(input)).id;
      props.onSaved(id);
    } catch (err) {
      setError(errorMessage(err, "missions"));
    } finally {
      setBusy(false);
    }
  }

  const label = (text: string, children: React.ReactNode) => (
    <label className="flex flex-col gap-2 text-base text-text-body">
      {text}
      {children}
    </label>
  );

  return (
    <StepScreen step={null} title={props.mission ? `Modifier : ${props.mission.title}` : t.create}>
      <form id="mission-form" onSubmit={(e) => void save(e)} className="flex flex-col gap-4">
        {label("Titre", <input required maxLength={120} className={inputClass} value={title} onChange={(e) => setTitle(e.target.value)} />)}
        {label(
          "Client (facultatif)",
          <select aria-label="Client" className={inputClass} value={clientId ?? ""} onChange={(e) => pickClient(e.target.value || null)}>
            <option value="">Aucun</option>
            {clients.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>,
        )}
        {label("Lieu", <textarea rows={2} maxLength={300} className={areaClass} value={place} onChange={(e) => setPlace(e.target.value)} />)}
        {label("Contact sur place", <input maxLength={80} className={inputClass} value={contactName} onChange={(e) => setContactName(e.target.value)} />)}
        {label("Téléphone", <input type="tel" inputMode="tel" maxLength={20} className={inputClass} value={contactPhone} onChange={(e) => setContactPhone(e.target.value)} />)}
        {label("Date prévue (facultative)", <input type="date" className={inputClass} value={scheduledOn} onChange={(e) => setScheduledOn(e.target.value)} />)}
        {scheduledOn && (
          <div className="grid grid-cols-2 gap-3">
            {label("Heure (facultative)", <input type="time" step={900} className={`${inputClass} amount`} value={startTime} onChange={(e) => setStartTime(e.target.value)} />)}
            {startTime
              ? label(
                  "Durée",
                  <select className={inputClass} value={duration} onChange={(e) => setDuration(Number(e.target.value))}>
                    {[...new Set([...DURATIONS, duration])].sort((a, b) => a - b).map((n) => (
                      <option key={n} value={n}>
                        {durationText(n)}
                      </option>
                    ))}
                  </select>,
                )
              : label("Dernier jour (si plusieurs jours)", <input type="date" min={scheduledOn} className={inputClass} value={endsOn} onChange={(e) => setEndsOn(e.target.value)} />)}
          </div>
        )}
        <fieldset className="flex flex-col gap-2">
          <legend className="pb-2 text-base text-text-body">Étapes</legend>
          {steps.map((s, i) => (
            <div key={i} className="flex gap-2">
              <input aria-label={`Étape ${i + 1}`} maxLength={120} className={inputClass} value={s} onChange={(e) => setSteps(steps.map((x, j) => (j === i ? e.target.value : x)))} />
              <Button variant="link" className="w-auto" aria-label={`Retirer l'étape ${i + 1}`} onClick={() => setSteps(steps.length === 1 ? [""] : steps.filter((_, j) => j !== i))}>
                Retirer
              </Button>
            </div>
          ))}
          {steps.length < MAX_STEPS && (
            <Button variant="link" className="w-auto justify-start" onClick={() => setSteps([...steps, ""])}>
              Ajouter une étape
            </Button>
          )}
        </fieldset>
        {label("Consignes", <textarea rows={3} maxLength={1000} className={areaClass} value={instructions} onChange={(e) => setInstructions(e.target.value)} />)}
        <fieldset className="flex flex-col gap-2">
          <legend className="pb-2 text-base text-text-body">Salariés</legend>
          {team.length === 0 && <p className="text-base text-text-muted">Aucun salarié pour l'instant. Ajoutez-en dans « Mon équipe ».</p>}
          {team.map((m) => (
            <CheckboxOption
              key={m.id}
              label={m.displayName}
              checked={assignees.includes(m.id)}
              onCheckedChange={(v) => setAssignees(v === true ? [...assignees, m.id] : assignees.filter((x) => x !== m.id))}
            />
          ))}
        </fieldset>
        {error && <Message tone="warning">{error}</Message>}
      </form>
      <BottomActions>
        <Button type="submit" form="mission-form" disabled={busy}>
          Enregistrer
        </Button>
        <Button variant="secondary" onClick={props.onBack}>
          Retour
        </Button>
      </BottomActions>
    </StepScreen>
  );
}
