import type { LocalSlot } from "./schemas.js";

/* Créneau en mots, en heure locale (« jeudi 17 décembre, de 8 h 00 à 10 h 00 ») : le même texte à l'écran et dans le devis. */
const DAYS = ["dimanche", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi"];
const MONTHS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];

export function dayText(date: string): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return `${DAYS[dow]} ${d === 1 ? "1er" : d} ${MONTHS[m - 1]}`;
}

export function hourText(hhmm: string): string {
  const [h, m] = hhmm.split(":");
  return `${Number(h)} h ${m}`;
}

export function slotText(s: LocalSlot): string {
  if (s.jours && s.jours > 1) return `${s.jours} jours à partir du ${dayText(s.date)}, ${hourText(s.debut)}`;
  return `${dayText(s.date)}, de ${hourText(s.debut)} à ${hourText(s.fin)}`;
}
