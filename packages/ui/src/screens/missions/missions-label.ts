import { missionLabel, type MissionStatus, type TradePack } from "@timbak/shared";
import { frDate } from "../quotes/quote-label.js";

/*
 * Textes des missions au métier choisi (T3.1) : Chantier, Intervention, Commande, Dossier, ou « Mission » si le
 * métier n'est pas encore choisi. Accord du genre écrit une fois ici.
 */
const FEMININE: Record<TradePack | "MISSION", boolean> = { CHANTIER: false, INTERVENTION: true, COMMANDE: true, DOSSIER: false, MISSION: true };
const elide = (word: string) => /^[aeéèiouh]/i.test(word);

export interface MissionTexts {
  singular: string;
  plural: string;
  list: string;
  create: string;
  fromQuote: string;
  none: string;
  noneForWorker: string;
  closedNotice: string;
  /** « du chantier », « de l'intervention », « de la commande », « du dossier ». */
  ofThe: string;
  feminine: boolean;
}

export function missionTexts(pack: TradePack | null): MissionTexts {
  const { singular, plural } = missionLabel(pack);
  const f = FEMININE[pack ?? "MISSION"];
  const low = singular.toLowerCase();
  const article = elide(low) ? "l'" : f ? "la " : "le ";
  return {
    singular,
    plural,
    list: `Mes ${plural.toLowerCase()}`,
    create: `${f ? "Nouvelle" : "Nouveau"} ${low}`,
    fromQuote: `Créer ${article}${low}`,
    none: `${f ? "Aucune" : "Aucun"} ${low} en cours.`,
    noneForWorker: `${f ? "Aucune" : "Aucun"} ${low} pour vous en ce moment.`,
    closedNotice: `${f ? "Cette" : "Ce"} ${low} n'est plus ${f ? "ouverte" : "ouvert"}.`,
    ofThe: `${elide(low) ? "de l'" : f ? "de la " : "du "}${low}`,
    feminine: f,
  };
}

export function missionStatusLabel(status: MissionStatus, pack: TradePack | null): { text: string; tone: "ok" | "pending" | "neutral" } {
  const e = FEMININE[pack ?? "MISSION"] ? "e" : "";
  switch (status) {
    case "A_FAIRE":
      return { text: "À faire", tone: "neutral" };
    case "COMMENCEE":
      return { text: `Commencé${e}`, tone: "pending" };
    case "TERMINEE":
      return { text: `Terminé${e}`, tone: "ok" };
    case "ANNULEE":
      return { text: `Annulé${e}`, tone: "neutral" };
  }
}

export function reportCountLabel(n: number): string {
  return n === 0 ? "Aucun envoi" : n === 1 ? "1 envoi" : `${n} envois`;
}

/** Durée d'un vocal, « 0:35 ». */
export function durationLabel(ms: number | null): string {
  const s = Math.round((ms ?? 0) / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Date prévue, ou « Sans date » : une seule formule partout (T3.2, retouche de T3.1). */
export function scheduledLabel(on: string | null): string {
  return on ? frDate(on) : "Sans date";
}
