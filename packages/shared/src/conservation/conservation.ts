import { addDays } from "../dates/local-date.js";
import { missionLabel } from "../missions/labels.js";
import type { TradePack } from "../onboarding/trade-pack.js";

/*
 * Durées de conservation (T4.3 1b, ADR-048), validées par Nicolas le 16/12 : photos et vocaux 3 ans après la clôture
 * de la mission ; fichiers d'un dossier 3 ans après le plus tardif de (clôture de la mission, rangement, dernier
 * fichier reçu) ; document signé 5 ans après la dernière signature (l'import s'il n'a jamais été signé). Avis 30 jours
 * avant ; effacement seulement 30 jours après un email parti. Jamais de facture, d'avoir ni de devis signé.
 */

export const CONSERVATION_KINDS = ["PHOTOS", "VOCAUX", "DOSSIER", "DOCUMENT"] as const;
export type ConservationKind = (typeof CONSERVATION_KINDS)[number];
export const NOTICE_DAYS = 30;
export const NOTICE_EVERY_DAYS = 7;

/** Élément d'un avis, tel qu'il est gardé en base (aucun libellé). */
export interface ConservationItem {
  kind: ConservationKind;
  /** Mission (photos, vocaux), dossier ou document. */
  id: string;
  count: number;
  dueOn: string;
}
/** Élément prêt à afficher : libellé relu au moment de l'affichage. */
export interface ConservationLine extends ConservationItem {
  label: string;
}

export interface RetentionAnchor {
  closedOn?: string | null;
  archivedOn?: string | null;
  lastReceivedOn?: string | null;
  lastSignedOn?: string | null;
  importedOn?: string | null;
}

/** Même jour N ans plus tard ; le 29 février devient le 28. */
function addYears(date: string, years: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const target = new Date(Date.UTC(y + years, m - 1, d));
  if (target.getUTCMonth() !== m - 1) target.setUTCDate(0);
  return target.toISOString().slice(0, 10);
}

const latest = (...ds: (string | null | undefined)[]): string | null => ds.filter((d): d is string => !!d).sort().at(-1) ?? null;

/** Date à partir de laquelle l'élément peut être effacé ; `null` : jamais (pas d'ancre). */
export function retentionDueOn(kind: ConservationKind, a: RetentionAnchor): string | null {
  switch (kind) {
    case "PHOTOS":
    case "VOCAUX":
      return a.closedOn ? addYears(a.closedOn, 3) : null;
    case "DOSSIER": {
      if (!a.closedOn && !a.archivedOn) return null;
      return addYears(latest(a.closedOn, a.archivedOn, a.lastReceivedOn) as string, 3);
    }
    case "DOCUMENT": {
      const anchor = a.lastSignedOn ?? a.importedOn;
      return anchor ? addYears(anchor, 5) : null;
    }
  }
}

/** L'élément entre dans la fenêtre d'avis (effaçable dans 30 jours au plus). */
export function noticeWindowOpen(dueOn: string, today: string): boolean {
  return dueOn <= addDays(today, NOTICE_DAYS);
}

/** Un nouvel avis au plus par semaine et par entreprise. */
export function newNoticeDue(lastCreatedOn: string | null, today: string): boolean {
  return lastCreatedOn === null || addDays(lastCreatedOn, NOTICE_EVERY_DAYS) <= today;
}

export interface NoticeState {
  emailStatus: "A_ENVOYER" | "ENVOYE" | "ECHEC" | "ABANDON";
  emailedOn: string | null;
  purgeOn: string;
}

/** Effacement permis : email parti depuis 30 jours au moins, date prévue atteinte. */
export function purgeAllowed(n: NoticeState, today: string): boolean {
  return n.emailStatus === "ENVOYE" && n.emailedOn !== null && addDays(n.emailedOn, NOTICE_DAYS) <= today && n.purgeOn <= today;
}

const MONTHS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];
function dayMonth(date: string): string {
  const [, m, d] = date.split("-").map(Number) as [number, number, number];
  return `${d === 1 ? "1er" : d} ${MONTHS[m - 1]}`;
}

/** « du chantier », « de l'intervention », « de la commande », « du dossier », « de la mission ». */
function ofThe(pack: TradePack | null): string {
  const w = missionLabel(pack).singular.toLowerCase();
  if (/^[aeiouéè]/.test(w)) return `de l'${w}`;
  return pack === "COMMANDE" || pack === null ? `de la ${w}` : `du ${w}`;
}

/** « le chantier », « l'intervention », « la commande », « le dossier », « la mission ». */
function the(pack: TradePack | null): string {
  return ofThe(pack).replace(/^du /, "le ").replace(/^de l'/, "l'").replace(/^de la /, "la ");
}

/** Ligne d'un élément, sans la date (« 12 photos du chantier « Payet » »). Accord : [sujet, verbe+participe]. */
function subject(l: ConservationLine, pack: TradePack | null): { text: string; plural: boolean; feminine: boolean } {
  switch (l.kind) {
    case "PHOTOS":
      return { text: `${l.count} photo${l.count > 1 ? "s" : ""} ${ofThe(pack)} « ${l.label} »`, plural: l.count > 1, feminine: true };
    case "VOCAUX":
      return { text: `${l.count} ${l.count > 1 ? "vocaux" : "vocal"} ${ofThe(pack)} « ${l.label} »`, plural: l.count > 1, feminine: false };
    case "DOSSIER":
      return { text: `Les fichiers du dossier « ${l.label} »`, plural: true, feminine: false };
    case "DOCUMENT":
      return { text: `Le document signé « ${l.label} »`, plural: false, feminine: false };
  }
}

/** Ligne de l'écran « Ce qui sera effacé » : « 12 photos du chantier « Payet » ». */
export const conservationLineText = (l: ConservationLine, pack: TradePack | null): string => subject(l, pack).text;
/** « le 15 janvier », « le 1er mars ». */
export const purgeDayText = (purgeOn: string): string => `le ${dayMonth(purgeOn)}`;

/** « Pour les garder, enregistrez-les sur votre ordinateur avant cette date[, ou rouvrez la commande concernée]. » */
export function keepAdvice(lines: readonly Pick<ConservationLine, "kind">[], pack: TradePack | null): string {
  const base = "Pour les garder, enregistrez-les sur votre ordinateur avant cette date";
  // Rouvrir ne garde que les photos et vocaux d'une mission (revue Fable, petit 4).
  if (!lines.some((l) => l.kind === "PHOTOS" || l.kind === "VOCAUX")) return `${base}.`;
  return `${base}, ou rouvrez ${the(pack)} ${pack === "COMMANDE" || pack === "INTERVENTION" || pack === null ? "concernée" : "concerné"}.`;
}

const verb = (plural: boolean, feminine: boolean) => `${plural ? "seront" : "sera"} effacé${feminine ? "e" : ""}${plural ? "s" : ""}`;

/** Titre de la carte d'accueil. */
export function noticeTitle(lines: readonly ConservationLine[], purgeOn: string, pack: TradePack | null): string {
  if (lines.length === 1) {
    const s = subject(lines[0] as ConservationLine, pack);
    return `${s.text} ${verb(s.plural, s.feminine)} le ${dayMonth(purgeOn)}.`;
  }
  return `${lines.length} éléments anciens seront effacés le ${dayMonth(purgeOn)}.`;
}

/** Email au dirigeant : texte fixe, aucune adresse web, aucun nom de client en plus des titres déjà affichés. */
export function noticeEmail(lines: readonly ConservationLine[], purgeOn: string, pack: TradePack | null): { subject: string; text: string } {
  const when = dayMonth(purgeOn);
  const items = lines.map((l) => `- ${subject(l, pack).text}`).join("\n");
  return {
    subject: `Timbak : des fichiers anciens seront effacés le ${when}`,
    text: [
      "Bonjour,",
      "",
      `Comme prévu par vos durées de conservation, ces fichiers anciens seront effacés le ${when} :`,
      "",
      items,
      "",
      `Rien à faire si ces fichiers ne vous servent plus. ${keepAdvice(lines, pack)}`,
      "",
      "Vos factures, avoirs et devis signés ne sont jamais effacés.",
      "",
      "Timbak",
    ].join("\n"),
  };
}

const shortId = (id: string) => id.replace(/-/g, "").slice(0, 6).toUpperCase();
export const anonymizedClientName = (id: string) => `Client anonymisé #${shortId(id)}`;
export const anonymizedMissionTitle = (id: string, pack: TradePack | null) => `${missionLabel(pack).singular} #${shortId(id)}`;
export const anonymizedFolderTitle = (id: string) => `Dossier #${shortId(id)}`;
export const anonymizedDocumentTitle = (id: string) => `Document #${shortId(id)}`;
