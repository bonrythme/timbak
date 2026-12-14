import type { ReportsOverviewDto } from "@timbak/shared";

/*
 * Textes de « Mes déclarations » (T2.4 étape 3c, ADR-034) : ce que Timbak déclare pour le dirigeant, sans aucun mot
 * technique. Les montants sont ceux calculés et envoyés par Timbak.
 */

export type ReportTone = "ok" | "pending" | "muted" | "blocked";
type Period = ReportsOverviewDto["periods"][number];
type ReviewReason = ReportsOverviewDto["toReview"][number]["reason"];

const MONTHS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const dayMonth = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;

/** « 1er septembre 2027 », « 12 octobre 2027 ». */
export function longDate(iso: string): string {
  const d = Number(iso.slice(8, 10));
  return `${d === 1 ? "1er" : d} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;
}

/** Envoi refusé par la plateforme : une phrase simple ; sa réponse brute reste dans Timbak (revue I7). */
export const REFUSED_REPORT_TEXT = "La plateforme n'a pas accepté cet envoi. Réessayez ; si cela recommence, nous regardons.";

export function reportsHeadline(o: ReportsOverviewDto): { text: string; tone: ReportTone } {
  switch (o.state) {
    case "A_JOUR":
      return { text: "Tout est à jour", tone: "ok" };
    case "AVANT_DEPART":
      return { text: `Les déclarations commencent le ${longDate(o.startsOn)}. Rien à faire.`, tone: "muted" };
    case "TERRITOIRE":
      return { text: "Votre territoire n'est pas concerné pour vos opérations locales", tone: "muted" };
    case "RYTHME_TVA":
      return { text: "Précisez votre rythme de TVA", tone: "pending" };
    case "NON_BRANCHE":
      return { text: "Activez les factures électroniques : vos déclarations partiront ensuite toutes seules.", tone: "pending" };
    case "BLOQUE":
      if (o.blockedBy === "REFUS_ADMINISTRATION") return { text: "Une déclaration a été refusée par l'administration : nous nous en occupons", tone: "blocked" };
      if (o.blockedBy === "EN_RETARD") return { text: "Une déclaration est en retard : nous nous en occupons", tone: "blocked" };
      return { text: "Une déclaration n'est pas partie", tone: "blocked" };
  }
}

/** « Novembre – décembre 2027 » ou « Septembre 2027 ». */
export function periodTitle(p: Pick<Period, "start" | "end">): string {
  const m1 = MONTHS[Number(p.start.slice(5, 7)) - 1]!;
  const m2 = MONTHS[Number(p.end.slice(5, 7)) - 1]!;
  return m1 === m2 ? `${cap(m1)} ${p.end.slice(0, 4)}` : `${cap(m1)} – ${m2} ${p.end.slice(0, 4)}`;
}

export function periodStatusText(p: Period): { text: string; tone: ReportTone } {
  if (p.status === "TRANSMISE") return { text: p.transmittedOn ? `Transmise le ${dayMonth(p.transmittedOn)}` : "Transmise", tone: "ok" };
  if (p.status === "REFUSEE_ADMINISTRATION") return { text: "Refusée par l'administration : nous nous en occupons", tone: "blocked" };
  return { text: p.sendWindow ? `Partira entre le ${dayMonth(p.sendWindow.from)} et le ${dayMonth(p.sendWindow.to)}` : "En cours", tone: "muted" };
}

const REVIEW: Record<ReviewReason, string> = {
  ETRANGER: "Client à l'étranger : à déclarer à part pour l'instant.",
  PROFESSIONNEL: "Professionnel : elle passe par la plateforme, pas par la déclaration.",
  TYPE_A_PRECISER: "Précisez si ce client est un particulier",
  CODE_POSTAL_A_COMPLETER: "Ajoutez le code postal de ce client",
  MONTANTS_A_VERIFIER: "Montants à vérifier : nous nous en occupons",
};
export const reviewText = (r: ReviewReason): string => REVIEW[r];

/** Carte d'accueil : seulement quand il faut répondre (rythme de TVA) ou quand quelque chose bloque. */
export function homeReportCard(o: ReportsOverviewDto | null): { title: string; text: string; button: string } | null {
  if (o?.state === "RYTHME_TVA") return { title: "Précisez votre rythme de TVA", text: "Vos déclarations attendent cette réponse.", button: "Préciser" };
  if (o?.state !== "BLOQUE") return null;
  // Seul un envoi refusé par la plateforme a un bouton [Réessayer] ; sinon la carte ne le promet pas (revue I6).
  if (o.blockedBy === "REFUS_ADMINISTRATION") return { title: "Une déclaration a été refusée par l'administration", text: "Nous nous en occupons. Rien à faire de votre côté.", button: "Voir" };
  if (o.blockedBy === "EN_RETARD") return { title: "Une déclaration est en retard", text: "Nous nous en occupons. Rien à faire de votre côté.", button: "Voir" };
  return { title: "Une déclaration n'est pas partie", text: "Regardez ce qui bloque et réessayez.", button: "Voir" };
  return null;
}

export const VAT_PERIOD_OPTIONS = [
  { value: "MENSUELLE", label: "Chaque mois" },
  { value: "TRIMESTRIELLE", label: "Chaque trimestre" },
] as const;
