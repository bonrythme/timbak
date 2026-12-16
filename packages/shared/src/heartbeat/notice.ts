import { missionLabel } from "../missions/labels.js";
import type { TradePack } from "../onboarding/trade-pack.js";

/*
 * Message de report d'une mission pas terminée le jour prévu (R5, [Prévenir le client], T4.2, ADR-046). Texte fixe :
 * aucun montant, aucune nouvelle date inventée ; il part comme un email ordinaire (niveau 2, à valider, 5 s).
 */

/** Source de l'action : une par mission (39 caractères, la base en accepte 40). */
export const delayNoticeSource = (missionId: string): string => `r5:${missionId}`;

const DAY = new Intl.DateTimeFormat("fr-FR", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });

/** « mercredi 16 décembre » pour une date du calendrier. */
export function frLongDay(date: string): string {
  return DAY.format(new Date(`${date}T12:00:00Z`));
}

export function delayNoticeEmail(i: { clientName: string | null; pack: TradePack | null; day: string; companyName: string; senderName: string | null }): { subject: string; text: string } {
  const label = missionLabel(i.pack).singular.toLowerCase();
  const signature = i.senderName ? `${i.senderName} — ${i.companyName}` : i.companyName;
  const hello = i.clientName ? `Bonjour ${i.clientName},` : "Bonjour,";
  return {
    subject: `Votre ${label} du ${frLongDay(i.day)}`,
    text: `${hello}\n\nNous n'avons pas pu terminer votre ${label} du ${frLongDay(i.day)} comme prévu. Nous revenons vers vous très vite pour convenir de la suite.\n\nBien cordialement,\n${signature}`,
  };
}
