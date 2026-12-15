import type { FieldReportKind } from "@timbak/shared";
import { durationLabel } from "../missions/missions-label.js";

/* Textes du Mode Terrain (T3.1) : courts, en blanc ou gris clair seulement à l'écran. */

/** Jour du téléphone (le salarié est sur place), « 2026-12-15 ». */
export function deviceDay(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function sentLabel(r: { kind: FieldReportKind; capturedAt: string; durationMs: number | null }): string {
  if (r.kind === "VOCAL") return `Vocal ${durationLabel(r.durationMs)}`;
  const d = new Date(r.capturedAt);
  return `Photo ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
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
