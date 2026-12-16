/* Textes du planning (T4.1) : heures « 9 h 00 » à l'heure de l'entreprise, jours en français, aucun mot technique. */

const DAYS = ["Dimanche", "Lundi", "Mardi", "Mercredi", "Jeudi", "Vendredi", "Samedi"];
const parts = new Map<string, Intl.DateTimeFormat>();

function clock(iso: string, timeZone?: string): { h: number; m: number } {
  const key = timeZone ?? "";
  let f = parts.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", ...(timeZone ? { timeZone } : {}) });
    parts.set(key, f);
  }
  const p = Object.fromEntries(f.formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return { h: Number(p["hour"]), m: Number(p["minute"]) };
}

/** « 9 h 00 ». Sans fuseau : heure de l'appareil. */
export function hourText(iso: string, timeZone?: string): string {
  const { h, m } = clock(iso, timeZone);
  return `${h} h ${String(m).padStart(2, "0")}`;
}

/** « 1 h », « 1 h 30 », « 45 min ». */
export function durationText(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `${h} h` : `${h} h ${String(m).padStart(2, "0")}`;
}

export function rangeText(r: { start: string; end: string }, timeZone?: string): string {
  return `${hourText(r.start, timeZone)} – ${hourText(r.end, timeZone)}`;
}

/** « Lundi 14 », « Vendredi 1er ». */
export function dayTitle(date: string): string {
  const d = new Date(`${date}T12:00:00Z`);
  const n = d.getUTCDate();
  return `${DAYS[d.getUTCDay()]} ${n === 1 ? "1er" : n}`;
}
const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/** Date du calendrier à l'heure donnée, « 2026-12-18 ». */
export function dateIn(iso: string, timeZone?: string): string {
  return new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", ...(timeZone ? { timeZone } : {}) }).format(new Date(iso));
}

export function nextFreeLabel(slot: { start: string; end: string } | null, timeZone?: string): string {
  if (!slot) return "Aucun créneau libre dans les 60 prochains jours.";
  const minutes = Math.round((Date.parse(slot.end) - Date.parse(slot.start)) / 60_000);
  return `Prochain créneau libre : ${lower(dayTitle(dateIn(slot.start, timeZone)))} à ${hourText(slot.start, timeZone)} (${durationText(minutes)})`;
}

/** « Agenda Google · lu il y a 4 min ». */
export function agendaReadLabel(s: { label: string; lastOkAt: string | null; lastError: string | null; createdAt: string }, now: Date): string {
  if (!s.lastOkAt) return `${s.label} · ${s.lastError ? "pas encore lu" : "lecture en cours"}`;
  const min = Math.floor((now.getTime() - Date.parse(s.lastOkAt)) / 60_000);
  if (min < 1) return `${s.label} · lu à l'instant`;
  if (min < 60) return `${s.label} · lu il y a ${min} min`;
  const h = Math.floor(min / 60);
  return `${s.label} · lu il y a ${h < 24 ? `${h} h` : `${Math.floor(h / 24)} j`}`;
}

/** Pourquoi un agenda n'a pas été lu (calme, une phrase). */
export function agendaErrorText(code: string | null): string | null {
  switch (code) {
    case null:
      return null;
    case "PAS_UN_AGENDA":
    case "ILLISIBLE":
      return "Ce lien ne donne pas un agenda lisible. Vérifiez l'adresse secrète copiée.";
    case "TROP_GROS":
      return "Cet agenda est trop volumineux pour être lu.";
    case "ADRESSE_REFUSEE":
      return "Cette adresse n'est plus acceptée. Retirez l'agenda puis ajoutez-le de nouveau.";
    default:
      return "Votre agenda n'a pas répondu. Timbak réessaie tout seul.";
  }
}

export function agendaStaleLabel(s: { label: string; since: string }): string {
  return `Votre agenda « ${s.label} » n'a pas pu être lu depuis 2 h. Les créneaux libres peuvent être faux.`;
}

/** Lundi de la semaine d'une date. */
export function weekStartOf(date: string): string {
  const d = new Date(`${date}T12:00:00Z`);
  const back = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - back);
  return d.toISOString().slice(0, 10);
}
export function shiftDays(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Carte du Mode Terrain : « Jeudi 17 · 8 h 30 », « Mardi 15 → jeudi 17 », « Mardi 15 » ; rien sans date. */
export function terrainWhen(m: { scheduledOn: string | null; startsAt: string | null; endsOn: string | null }, timeZone?: string): string | null {
  if (m.startsAt) return `${dayTitle(dateIn(m.startsAt, timeZone))} · ${hourText(m.startsAt, timeZone)}`;
  if (!m.scheduledOn) return null;
  if (m.endsOn && m.endsOn !== m.scheduledOn) return `${dayTitle(m.scheduledOn)} → ${lower(dayTitle(m.endsOn))}`;
  return dayTitle(m.scheduledOn);
}

/** Heure d'un formulaire, « 09:00 », à l'heure de l'entreprise. */
export function timeInput(iso: string, timeZone?: string): string {
  const { h, m } = clock(iso, timeZone);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/** Fiche d'une mission (dirigeant) : « Jeudi 17 décembre · 8 h 30 (1 h 30) », « Mardi 15 → jeudi 17 » ; rien sans date. */
export function adminWhen(m: { scheduledOn: string | null; startTime: string | null; durationMinutes: number | null; endsOn: string | null }): string | null {
  if (!m.scheduledOn) return null;
  if (m.startTime) {
    const [h, min] = m.startTime.split(":");
    return `${dayTitle(m.scheduledOn)} · ${Number(h)} h ${min}${m.durationMinutes ? ` (${durationText(m.durationMinutes)})` : ""}`;
  }
  if (m.endsOn && m.endsOn !== m.scheduledOn) return `${dayTitle(m.scheduledOn)} → ${lower(dayTitle(m.endsOn))}`;
  return null;
}
