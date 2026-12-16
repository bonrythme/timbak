import { missionLabel } from "../missions/labels.js";
import type { TradePack } from "../onboarding/trade-pack.js";

/*
 * Accueil (T4.2, ADR-046) : une seule liste triée, une carte par famille, un sujet dans une seule carte, sujets
 * masqués jusqu'à demain, 3 cartes au plus. Même règle pour l'écran, la route de masquage et la ligne du briefing.
 */

/** Ordre unifié (le premier gagne), validé par Nicolas le 16/12. */
export const HOME_FAMILY_ORDER = [
  "TVA_MAJOREE",
  "TVA_AN_DERNIER",
  "MISSION_DU_JOUR",
  "ACTIONS",
  "FACTURES_REFUSEES",
  "DEMANDES",
  "AGENDA",
  "CRENEAU",
  "RELANCE_EMAIL",
  "A_FACTURER",
  "DEVIS",
  "DECLARATION",
  "PIECE",
  "TERRAIN",
  "RECUES",
  "VIREMENTS",
  "TAUX",
  "CONSERVATION",
  "URSSAF",
  "SEUIL_TVA",
  "BUDGET",
  "SIGNATURE",
] as const;
export type HomeFamily = (typeof HOME_FAMILY_ORDER)[number];

/** Familles jamais masquées : la TVA obligatoire (vrai blocage) ; le budget garde son « Compris » de l'appareil. */
export const UNHIDEABLE_FAMILIES: readonly HomeFamily[] = ["TVA_MAJOREE", "BUDGET"];

/**
 * Texte d'une carte : morceaux de texte, montants ou dates (`amount`, chiffres alignés) et nombre accordé (`n` :
 * singulier, pluriel), calculé sur les sujets qui restent après masquage ; `since` (actions anciennes, R9) devient
 * « , depuis N jours » ou « , dont K depuis N jours » sur les sujets restants seulement.
 */
export type HomeText = (string | { amount: string } | { n: readonly [string, string] } | { since: readonly { subject: string; days: number }[] })[];

/** Écrans qu'une carte peut ouvrir (liste fermée). */
export type HomeTarget =
  | { screen: "actions" }
  | { screen: "taux" }
  | { screen: "signature" }
  | { screen: "demandes" }
  | { screen: "demande"; id: string }
  | { screen: "factures-refusees" }
  | { screen: "facture"; id: string }
  | { screen: "relance-email" }
  | { screen: "declarations" }
  | { screen: "recues" }
  | { screen: "pointer" }
  | { screen: "chiffres"; tab: "declarer" | "seuils" }
  | { screen: "planning" }
  | { screen: "missions" }
  | { screen: "mission"; id: string }
  | { screen: "prevenir"; missionId: string }
  | { screen: "devis-liste" }
  | { screen: "envoyer-devis"; id: string }
  | { screen: "devis"; id: string }
  | { screen: "facturer"; missionId: string; quoteId: string }
  | { screen: "dossiers" }
  | { screen: "dossier"; id: string }
  | { screen: "a-effacer" };

export type HomeAction = { label: string; to: HomeTarget } | { label: "Compris"; dismissBudget: true };

export interface HomeCandidate {
  family: HomeFamily;
  /** `request:<id>`, `action:<id>`, `quote:<id>`, `mission:<id>`, `piece:<id>` ; vide → la famille. */
  subjects: string[];
  tone: "warning" | "pending" | "neutral";
  title: HomeText;
  text?: string;
  action: HomeAction;
  /** Lien discret sous le geste principal (même style que « Masquer jusqu'à demain »), pour une carte seule. */
  link?: { label: string; to: HomeTarget };
  hideable: boolean;
  /** Nombre d'éléments que représente un candidat à un seul sujet (factures refusées, remontées d'un chantier). */
  count?: number;
  /** Titre et geste quand plusieurs sujets de cette nature restent dans la famille. */
  many?: { title: HomeText; text?: string; action: HomeAction };
}

/** Titre commun d'une famille quand des candidats de natures différentes s'y retrouvent. */
const FAMILY_MANY: Partial<Record<HomeFamily, { title: HomeText; text?: string; action: HomeAction }>> = {
  DEMANDES: { title: [{ n: ["demande à traiter", "demandes à traiter"] }], action: { label: "Voir", to: { screen: "demandes" } } },
  DEVIS: { title: [{ n: ["devis à regarder", "devis à regarder"] }], action: { label: "Voir", to: { screen: "devis-liste" } } },
};

export function subjectsOf(c: Pick<HomeCandidate, "family" | "subjects">): string[] {
  return c.subjects.length > 0 ? c.subjects : [c.family];
}

/** Texte brut (tests, lecteurs d'écran). */
export function homeTextPlain(t: HomeText, n = 1): string {
  return resolve(t, n, null)
    .map((p) => (typeof p === "string" ? p : "amount" in p ? p.amount : ""))
    .join("");
}

function sinceText(old: readonly { subject: string; days: number }[], n: number, remaining: ReadonlySet<string> | null): string {
  const kept = remaining ? old.filter((o) => remaining.has(o.subject)) : old;
  if (kept.length === 0) return "";
  const d = Math.max(...kept.map((o) => o.days));
  return n === 1 ? `, depuis ${d} jour${d > 1 ? "s" : ""}` : `, dont ${kept.length} depuis ${d} jour${d > 1 ? "s" : ""}`;
}

/** Remplace les nombres accordés et les « depuis » par leur valeur, sur les sujets restants (`null` : tous). */
function resolve(t: HomeText, n: number, remaining: ReadonlySet<string> | null): HomeText {
  return t.map((p) => (typeof p === "object" && "n" in p ? `${n} ${n === 1 ? p.n[0] : p.n[1]}` : typeof p === "object" && "since" in p ? sinceText(p.since, n, remaining) : p));
}

const rank = (f: HomeFamily) => HOME_FAMILY_ORDER.indexOf(f);

interface Group {
  family: HomeFamily;
  parts: { c: HomeCandidate; subjects: string[] }[];
}

/** Sujets donnés chacun à sa famille la plus prioritaire, puis groupés par famille (masqués retirés si demandé). */
function groups(cs: readonly HomeCandidate[], hidden: ReadonlySet<string> | null): Group[] {
  const sorted = cs.map((c, i) => ({ c, i })).sort((a, b) => rank(a.c.family) - rank(b.c.family) || a.i - b.i);
  const owner = new Map<string, HomeFamily>();
  for (const { c } of sorted) for (const s of subjectsOf(c)) if (!owner.has(s)) owner.set(s, c.family);
  const out: Group[] = [];
  const taken = new Set<string>();
  for (const { c } of sorted) {
    const subjects = subjectsOf(c).filter((s) => {
      if (owner.get(s) !== c.family || taken.has(`${c.family}|${s}`)) return false;
      taken.add(`${c.family}|${s}`);
      return !(hidden && c.hideable && !UNHIDEABLE_FAMILIES.includes(c.family) && hidden.has(`${c.family}|${s}`));
    });
    if (subjects.length === 0) continue;
    const last = out.at(-1);
    if (last?.family === c.family) last.parts.push({ c, subjects });
    else out.push({ family: c.family, parts: [{ c, subjects }] });
  }
  return out;
}

/** Nombre d'éléments d'un groupe : sujets restants, ou nombre déclaré d'un candidat à un seul sujet. */
function countOf(g: Group): number {
  return g.parts.reduce((t, p) => t + (p.c.subjects.length > 1 ? p.subjects.length : (p.c.count ?? 1)), 0);
}

function cardOf(g: Group): HomeCandidate {
  const first = g.parts[0]!.c;
  const n = countOf(g);
  const subjects = g.parts.flatMap((p) => (p.c.subjects.length > 0 ? p.subjects : []));
  const remaining = new Set(subjects);
  if (g.parts.length === 1) return { ...first, subjects, title: resolve(first.title, n, remaining), count: n };
  const manys = g.parts.map((p) => p.c.many);
  const same = manys.every((m) => m !== undefined && JSON.stringify(m) === JSON.stringify(manys[0]));
  const many = same ? manys[0] : (FAMILY_MANY[g.family] ?? manys.find((m) => m !== undefined));
  if (!many) return { ...first, subjects, title: resolve(first.title, n, remaining), count: n };
  const card: HomeCandidate = { ...first, subjects, title: resolve(many.title, n, remaining), action: many.action, count: n };
  delete card.many;
  delete card.link;
  if (many.text !== undefined) card.text = many.text;
  else delete card.text;
  return card;
}

/**
 * Les cartes de l'accueil : 1) chaque sujet va à sa famille la plus prioritaire ; 2) les sujets masqués sont retirés
 * (jamais redescendus ailleurs) ; 3) une carte par famille ; 4) `limit` cartes, le reste dans `more` (« Mes points du
 * jour »). Plusieurs candidats d'une famille : le premier fourni donne le titre s'il reste seul.
 */
export function pickHomeCards(
  cs: readonly HomeCandidate[],
  hidden: readonly { family: HomeFamily | string; subject: string }[],
  limit = 3,
): { cards: HomeCandidate[]; more: HomeCandidate[] } {
  const set = new Set(hidden.map((h) => `${h.family}|${h.subject}`));
  const all = groups(cs, set).map(cardOf);
  return { cards: all.slice(0, limit), more: all.slice(limit) };
}

/** Libellé court de chaque famille dans la ligne du briefing ; les autres familles n'y entrent pas. */
function lineLabel(f: HomeFamily, pack: TradePack | null): readonly [string, string] | null {
  const plural = missionLabel(pack).plural.toLowerCase();
  const singular = missionLabel(pack).singular.toLowerCase();
  switch (f) {
    case "ACTIONS":
      return ["action à valider", "actions à valider"];
    case "FACTURES_REFUSEES":
      return ["facture à corriger", "factures à corriger"];
    case "DEMANDES":
      return ["demande à traiter", "demandes à traiter"];
    case "CRENEAU":
      return ["créneau sans réponse", "créneaux sans réponse"];
    case "A_FACTURER":
      return [`${singular} à facturer`, `${plural} à facturer`];
    case "DEVIS":
      return ["devis à regarder", "devis à regarder"];
    case "PIECE":
      return ["pièce à regarder", "pièces à regarder"];
    case "TERRAIN":
      return ["remontée à regarder", "remontées à regarder"];
    default:
      return null;
  }
}

/**
 * Ligne du briefing (07 h 30) : calculée sur tous les candidats, avant masquage (la même pour tous les dirigeants).
 * Les chiffres viennent du code, jamais de l'assistant.
 */
export function briefingLine(cs: readonly HomeCandidate[], missionsToday: number, pack: TradePack | null): string {
  const items: string[] = [];
  const label = missionLabel(pack);
  if (missionsToday > 0) items.push(`${missionsToday} ${(missionsToday === 1 ? label.singular : label.plural).toLowerCase()}`);
  const all = groups(cs, null);
  let others = 0;
  for (const g of all) {
    const l = lineLabel(g.family, pack);
    if (!l) {
      others += 1;
      continue;
    }
    const n = countOf(g);
    items.push(`${n} ${n === 1 ? l[0] : l[1]}`);
  }
  // Jamais « Rien à signaler » au-dessus d'une carte (revue Fable n° 1) : les familles sans libellé comptent en « points ».
  if (others > 0 && items.length < 3) items.push(`${others} ${items.length > 0 ? (others === 1 ? "autre point" : "autres points") : others === 1 ? "point" : "points"} à regarder`);
  if (items.length === 0) return "Rien à signaler aujourd'hui.";
  return `Aujourd'hui : ${items.slice(0, 3).join(", ")}.`;
}
