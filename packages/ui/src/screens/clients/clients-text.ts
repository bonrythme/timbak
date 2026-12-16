import { formatCents, type ClientSummary, type OverviewLine, type OverviewSection, type SearchGroup, type SearchItem, type TradePack } from "@timbak/shared";
import { folderStateLabel } from "../folders/folders-text.js";
import { missionStatusLabel, missionTexts, scheduledLabel } from "../missions/missions-label.js";
import { frDate, quoteStateLabel } from "../quotes/quote-label.js";
import { docStateLabel } from "../documents/documents-text.js";
import { stateText } from "../einvoice/einvoice-label.js";
import type { Tone } from "../catalog/stock-label.js";
import type { FolderState, MissionStatus, QuoteDisplayState, ExternalDocState, ReceivedInvoiceState } from "@timbak/shared";

/* Textes du classeur (ADR-043) : « Mes clients », fiche client, recherche. Aucun calcul de montant ici (affichage). */
export const CLIENTS_TEXT = {
  listTitle: "Mes clients",
  archivedTitle: "Clients archivés",
  showArchived: "Clients archivés",
  showCurrent: "Mes clients",
  newClient: "Nouveau client",
  none: "Aucun client pour l'instant.",
  noneArchived: "Aucun client archivé.",
  backHome: "Retour à l'accueil",
  back: "Retour",
  edit: "Modifier",
  invoicedThisYear: (year: number) => `Facturé en ${year}`,
  invoicedHelp: "TTC, avoirs déduits",
  due: "Reste à payer",
  dueHelp: (n: number) => (n === 0 ? "rien en attente" : n === 1 ? "1 facture" : `${n} factures`),
  seeAll: (n: number) => `Tout voir (${n})`,
  seeLess: "Voir moins",
  newQuote: "Nouveau devis",
  archive: "Archiver ce client",
  archiveTitle: "Archiver ce client ?",
  archiveYes: "Archiver",
  archiveNo: "Garder",
  archived: "Client archivé",
  restore: "Ressortir ce client",
  restored: "Client ressorti.",
  archivedDone: "Client archivé.",
  emptyCard: "Rien pour ce client pour l'instant.",
  searchPlaceholder: "Client, numéro ou montant",
  searchLabel: "Chercher",
  searchTitle: "Chercher",
  searchHint: "Tapez au moins 2 lettres, ou un chiffre.",
  accountant: "Pour mon comptable",
  anonymize: "Anonymiser ce client",
  anonymizeTitle: "Anonymiser ce client ?",
  anonymizeText: "Son nom, ses coordonnées et ses demandes seront effacés. Ses factures et devis signés restent tels quels. Ce geste est définitif.",
  anonymizeYes: "Anonymiser",
  anonymizeNo: "Annuler",
  anonymizedDone: "Client anonymisé.",
  anonymizedOn: (day: string) => `Client anonymisé le ${day}`,
} as const;

/** Refus de l'anonymisation (ADR-048, D1) en mots simples ; `null` = autre erreur, message général. */
export function anonymizeRefusal(code: string, pack: TradePack | null): string | null {
  if (code === "FACTURE_EN_COURS") return "Réglez ou annulez d'abord ses factures en cours.";
  if (code === "MISSION_EN_COURS") return `Terminez ou annulez d'abord ses ${missionTexts(pack).plural.toLowerCase()} en cours.`;
  if (code === "ACTION_EN_COURS") return "Un envoi à ce client part en ce moment. Réessayez dans une minute.";
  return null;
}

const SECTION: Record<Exclude<OverviewSection, "MISSIONS">, string> = { QUOTES: "Devis", INVOICES: "Factures", FOLDERS: "Dossiers administratifs", DOCUMENTS: "Documents signés" };
const GROUP: Record<Exclude<SearchGroup, "MISSIONS">, string> = { CLIENTS: "Clients", QUOTES: "Devis", INVOICES: "Factures", RECEIVED: "Factures reçues", FOLDERS: "Dossiers administratifs", DOCUMENTS: "Documents signés" };

export const sectionTitle = (key: OverviewSection, count: number, pack: TradePack | null) => `${key === "MISSIONS" ? missionTexts(pack).plural : SECTION[key]} (${count})`;
export const searchGroupTitle = (key: SearchGroup, pack: TradePack | null) => (key === "MISSIONS" ? missionTexts(pack).plural : GROUP[key]);

export function summaryText(s: ClientSummary | undefined): string {
  if (!s || s.dueCount === 0) return "Rien en cours";
  return `${s.dueCount === 1 ? "1 facture à payer" : `${s.dueCount} factures à payer`} · ${formatCents(s.dueCents)}`;
}

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
/** Activité la plus récente d'abord ; clients sans activité ensuite, par nom. */
export function sortClients<T extends { id: string; name: string }>(clients: readonly T[], summaries: readonly ClientSummary[]): T[] {
  const last = new Map(summaries.map((s) => [s.clientId, s.lastActivityAt]));
  return [...clients].sort((a, b) => {
    const la = last.get(a.id) ?? null;
    const lb = last.get(b.id) ?? null;
    if (la !== lb) {
      if (la === null) return 1;
      if (lb === null) return -1;
      return la < lb ? 1 : -1;
    }
    return fold(a.name).localeCompare(fold(b.name), "fr");
  });
}

const INVOICE_STATE: Record<string, { text: string; tone: Tone }> = {
  BROUILLON: { text: "Brouillon", tone: "neutral" },
  A_PAYER: { text: "À payer", tone: "pending" },
  EN_RETARD: { text: "En retard", tone: "pending" },
  PAYEE: { text: "Payée", tone: "ok" },
  ANNULEE_PAR_AVOIR: { text: "Annulée par un avoir", tone: "neutral" },
  A_REMBOURSER: { text: "Trop payé : à rembourser", tone: "pending" },
};
const dateText = (d: string | null) => (d ? frDate(d) : null);
const join = (...parts: (string | null)[]) => parts.filter((p): p is string => p !== null && p !== "").join(" · ");

/** Une ligne de la fiche client : ce qui est trouvé en titre, l'état en mots + montant + date en détail. */
export function overviewLineText(section: OverviewSection, l: OverviewLine, pack: TradePack | null): { title: string; detail: string; tone: Tone } {
  switch (section) {
    case "QUOTES": {
      const s = quoteStateLabel(l.state as QuoteDisplayState, null);
      return { title: l.label ?? "Devis en préparation", detail: join(s.text, l.amountCents === null ? null : formatCents(l.amountCents), dateText(l.date)), tone: s.tone };
    }
    case "INVOICES": {
      const avoir = l.kind === "AVOIR" && l.state !== "BROUILLON";
      const s = avoir ? { text: "Avoir", tone: "neutral" as const } : (INVOICE_STATE[l.state] ?? INVOICE_STATE.A_PAYER!);
      const amount = l.amountCents === null || l.state === "BROUILLON" ? null : formatCents(avoir ? -l.amountCents : l.amountCents);
      return { title: l.label ?? "Facture en préparation", detail: join(s.text, amount, dateText(l.date)), tone: s.tone };
    }
    case "FOLDERS": {
      const s = l.archived ? { text: "Rangé", tone: "neutral" as const } : folderStateLabel(l.state as FolderState);
      return { title: l.label ?? "Dossier", detail: join(s.text, dateText(l.date)), tone: s.tone };
    }
    case "MISSIONS": {
      const s = missionStatusLabel(l.state as MissionStatus, pack);
      return { title: l.label ?? missionTexts(pack).singular, detail: join(s.text, scheduledLabel(l.date)), tone: s.tone };
    }
    case "DOCUMENTS":
      return { title: l.label ?? "Document", detail: join(l.archived ? "Rangé" : docStateLabel(l.state as ExternalDocState), dateText(l.date)), tone: l.state === "IMPORTE" ? "pending" : "ok" };
  }
}

export interface PendingCounts {
  dueCount: number;
  waitingQuotes: number;
  openFolders: number;
  openMissions: number;
}
/** Ce qui reste en cours chez ce client, en mots, pour la confirmation d'archivage (réponse de Nicolas, question 2). */
export function pendingItems(c: PendingCounts, pack: TradePack | null): string[] {
  const t = missionTexts(pack);
  const out: string[] = [];
  if (c.dueCount > 0) out.push(c.dueCount === 1 ? "1 facture à payer" : `${c.dueCount} factures à payer`);
  if (c.waitingQuotes > 0) out.push(`${c.waitingQuotes} devis en attente`);
  if (c.openFolders > 0) out.push(c.openFolders === 1 ? "1 dossier ouvert" : `${c.openFolders} dossiers ouverts`);
  if (c.openMissions > 0) out.push(`${c.openMissions} ${(c.openMissions === 1 ? t.singular : t.plural).toLowerCase()} en cours`);
  return out;
}
export function archiveConfirm(name: string, pending: readonly string[], pack: TradePack | null = null): string {
  const base = `${name} ne vous sera plus proposé pour les nouveaux devis, factures, dossiers et ${missionTexts(pack).plural.toLowerCase()}. Tout ce qui existe est gardé, et vous pourrez ressortir ce client à tout moment.`;
  return pending.length === 0 ? base : `${base} Il reste : ${pending.join(", ")}. Les relances et les dossiers continuent.`;
}

/** Une ligne de résultat : ce qui a été trouvé + un détail (client, montant, état). */
export function searchItemText(key: SearchGroup, i: SearchItem): { title: string; detail: string | null } {
  const money = i.amountCents === null ? null : i.currency && i.currency !== "EUR" ? `${formatCents(i.amountCents).replace(" €", "")} ${i.currency}` : formatCents(key === "INVOICES" && i.state === "AVOIR" ? -i.amountCents : i.amountCents);
  const d = (() => {
    switch (key) {
      case "CLIENTS":
        return join(i.detail, i.archived ? "archivé" : null);
      case "INVOICES":
        return join(i.state === "AVOIR" ? "Avoir" : null, i.detail, money);
      case "RECEIVED":
        return join(i.detail, money, i.state && i.state !== "A_REGARDER" && i.state !== "VALIDEE" && i.state !== "PAYEE" ? stateText(i.state as ReceivedInvoiceState).text : null);
      case "QUOTES":
        return join(i.detail, money);
      default:
        return join(i.detail, i.archived ? "rangé" : null);
    }
  })();
  return { title: i.label, detail: d === "" ? null : d };
}

export const noResultText = (q: string) => `Rien trouvé pour « ${q.trim()} ».`;

/* « Pour mon comptable » (Classeur, ADR-043). Le bouton dit « Télécharger » : le mot ZIP n'est que dans le nom du fichier. */
export const EXPORT_TEXT = {
  title: "Pour mon comptable",
  intro: "Toutes vos pièces de la période, rangées dans un seul fichier à transmettre.",
  oneMonth: "Un mois",
  wholeYear: "Toute l'année",
  month: "Mois",
  year: "Année",
  folders: "Joindre les dossiers administratifs",
  foldersHelp: "Seulement si votre comptable en a besoin : ils alourdissent le fichier.",
  download: "Télécharger",
  preparing: "Préparation… cela peut prendre une minute.",
  done: "Fichier téléchargé.",
  tooBig: "Trop gros pour un seul fichier : exportez mois par mois, ou sans les dossiers administratifs.",
  busy: "Un export est déjà en cours.",
  helpTitle: "Ce que contient le fichier",
  help: "Vos factures émises et reçues avec deux tableurs, le livre des recettes ou l'analyse d'activité, vos frais, et une page « Lisez-moi » qui signale ce qui manque. Les brouillons et les devis n'y sont pas.",
  back: "Retour à l'accueil",
} as const;

const MONTHS = ["Janvier", "Février", "Mars", "Avril", "Mai", "Juin", "Juillet", "Août", "Septembre", "Octobre", "Novembre", "Décembre"];
const shift = (y: number, m: number, d: number) => {
  const t = y * 12 + (m - 1) - d;
  return { y: Math.floor(t / 12), m: (t % 12) + 1 };
};
const ym = (x: { y: number; m: number }) => `${x.y}-${String(x.m).padStart(2, "0")}`;
const parts = (today: string) => ({ y: Number(today.slice(0, 4)), m: Number(today.slice(5, 7)) });

/** Les 13 derniers mois (celui en cours compris), du plus récent au plus ancien. */
export function monthChoices(today: string): { value: string; label: string }[] {
  const { y, m } = parts(today);
  return Array.from({ length: 13 }, (_, i) => {
    const x = shift(y, m, i);
    return { value: ym(x), label: `${MONTHS[x.m - 1]} ${x.y}` };
  });
}
/** Mois dernier : le plus souvent demandé par le comptable. */
export const defaultMonth = (today: string) => ym(shift(parts(today).y, parts(today).m, 1));
export const yearChoices = (today: string) => [0, 1, 2].map((d) => parts(today).y - d);
/** Année dernière en janvier (clôture), année en cours ensuite. */
export const defaultYear = (today: string) => (parts(today).m === 1 ? parts(today).y - 1 : parts(today).y);
export function exportFileName(company: string, period: { month: string } | { year: number }): string {
  const name = company.replace(/[\\/:*?"<>|\p{Cc}]/gu, "_").trim() || "Mon entreprise";
  return `Timbak - ${name} - ${"month" in period ? period.month : period.year}.zip`;
}
