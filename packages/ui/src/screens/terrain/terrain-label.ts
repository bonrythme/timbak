import type { FieldReportKind } from "@timbak/shared";
import { durationLabel } from "../missions/missions-label.js";
import { dateIn } from "../planning/planning-text.js";
import { frTimeIn } from "../quotes/quote-label.js";

/* Textes du Mode Terrain (T3.1) : courts, en blanc ou gris clair seulement à l'écran. */

/**
 * Jour au fuseau de l'entreprise, « 2026-12-15 » (T4.3 1c, choix de Nicolas du 16/12) : le salarié et son dirigeant
 * voient le même « aujourd'hui », quel que soit le réglage du téléphone.
 */
export function orgDay(iso: string, timeZone: string): string {
  return dateIn(iso, timeZone);
}

/** « Photo 06:29 », « Vocal 0:02 · 06:29 » (durée puis heure de prise, au fuseau de l'entreprise). */
export function sentLabel(r: { kind: FieldReportKind; capturedAt: string; durationMs: number | null }, timeZone: string): string {
  const time = frTimeIn(r.capturedAt, timeZone);
  return r.kind === "VOCAL" ? `Vocal ${durationLabel(r.durationMs)} · ${time}` : `Photo ${time}`;
}

/** Prises gardées sur le téléphone en attendant le réseau (T3.2) ; rien si aucune. Ambre à l'écran, jamais de pastille. */
export function pendingLabel(n: number): string | null {
  return n > 0 ? `En attente de réseau (${n})` : null;
}

/** Pourquoi une prise n'est pas partie (refus définitif, T3.2). `closedNotice` : « Ce chantier n'est plus ouvert. » */
export function notSentLabel(code: string | null, closedNotice = "Ce travail n'est plus ouvert."): string {
  switch (code) {
    case "FERMEE":
    case "INTROUVABLE":
      return `Pas envoyé — ${closedNotice.charAt(0).toLowerCase()}${closedNotice.slice(1).replace(/\.$/, "")}`;
    case "TROP_ANCIENNE":
      return "Pas envoyé — trop ancienne pour être envoyée";
    case "HEURE_FUTURE":
      return "Pas envoyé — l'heure du téléphone est fausse";
    case "CONFLIT":
      return "Pas envoyé — déjà reçu avec un autre contenu";
    case "TOUJOURS_PAS_PARTI":
      return "Toujours pas parti : prévenez votre responsable";
    default:
      return "Pas envoyé — ce fichier n'a pas pu être envoyé";
  }
}

export function earlierLabel(e: { photos: number; vocals: number }): string | null {
  const parts: string[] = [];
  if (e.photos > 0) parts.push(e.photos === 1 ? "1 photo" : `${e.photos} photos`);
  if (e.vocals > 0) parts.push(e.vocals === 1 ? "1 vocal" : `${e.vocals} vocaux`);
  if (parts.length === 0) return null;
  const total = e.photos + e.vocals;
  // Accord sur le dernier nom : « photo envoyée », « vocal envoyé », pluriel dès 2 envois.
  const fem = e.vocals === 0;
  return `${parts.join(" et ")} ${total > 1 ? (fem ? "envoyées" : "envoyés") : fem ? "envoyée" : "envoyé"} avant`;
}
