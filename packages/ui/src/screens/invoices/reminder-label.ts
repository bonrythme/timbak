import type { ReminderHistoryItem } from "@timbak/shared";
import type { Tone } from "../catalog/stock-label.js";

const RANK = { 1: "1re", 2: "2e", 3: "3e" } as const;

/** « 2027-01-15T04:01Z » → « 15/01 », dans le fuseau donné (celui de l'appareil par défaut). */
function dayMonth(iso: string, timeZone?: string): string {
  const parts = new Intl.DateTimeFormat("fr-FR", { day: "2-digit", month: "2-digit", ...(timeZone ? { timeZone } : {}) }).formatToParts(new Date(iso));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("day")}/${get("month")}`;
}

/** Une ligne de l'historique des relances, sur la fiche de la facture (T2.5). */
export function reminderHistoryLabel(r: ReminderHistoryItem, timeZone?: string): { text: string; tone: Tone } {
  const rank = `${RANK[r.step]} relance`;
  switch (r.status) {
    case "A_VALIDER":
      return { text: `${rank} prête, à valider`, tone: "pending" };
    case "ENVOYEE":
      return { text: `${rank} envoyée le ${dayMonth(r.at, timeZone)}`, tone: "ok" };
    case "ECARTEE":
      return { text: `${rank} écartée : la facture a changé`, tone: "neutral" };
    case "IGNOREE":
      return { text: `${rank} ignorée le ${dayMonth(r.at, timeZone)}`, tone: "neutral" };
    case "PAS_PARTIE":
      return { text: `${rank} pas partie : regardez dans « À valider »`, tone: "pending" };
    case "NON_CONFIRMEE":
      return { text: `${rank} : envoi non confirmé, regardez dans « À valider »`, tone: "pending" };
  }
}

/** Titre de la carte d'accueil : des relances attendent une adresse email. */
export const REMINDERS_MISSING_EMAIL_TITLE = (n: number): string => (n > 1 ? `${n} relances attendent l'email du client` : "1 relance attend l'email du client");

/** Liens d'arrêt et de reprise, et leur explication. */
export const REMINDERS_STOP_TEXT = {
  stop: "Ne plus relancer cette facture",
  resume: "Reprendre les relances",
  stopped: "Relances arrêtées pour cette facture.",
  stoppedDone: "Les relances de cette facture sont arrêtées.",
  resumedDone: "Les relances de cette facture reprennent.",
} as const;

/** Relance qui n'est pas partie (« À valider ») : ce qui se passe ensuite, sans bouton « Préparer à nouveau ». */
export function reminderRetryText(outcome: "REFUSE" | "ERREUR" | "INCERTAIN" | null): string {
  if (outcome === "REFUSE") return "Corrigez l'email du client dans sa fiche : la relance sera préparée de nouveau.";
  if (outcome === "INCERTAIN") return "Vérifiez auprès du client avant de le relancer de nouveau.";
  return "La facture a changé : la relance sera préparée de nouveau si elle est toujours due.";
}
