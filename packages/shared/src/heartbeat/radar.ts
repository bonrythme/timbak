import { addDays, localDate } from "../dates/local-date.js";
import { missionLabel } from "../missions/labels.js";
import type { TradePack } from "../onboarding/trade-pack.js";
import { localMinutes, weekDayOf } from "../planning/time.js";
import type { Territory } from "../tax-rates/schemas.js";
import type { HomeAction, HomeCandidate, HomeText } from "./home.js";

/*
 * Radar à promesses (T4.2, ADR-046) : neuf détecteurs, et seulement eux. Les faits viennent de la base (sous RLS) ; ces
 * fonctions pures décident à la minute près et écrivent la notice. Aucun appel à l'assistant.
 */

const H = 3_600_000;
/** « de Mme Payet », « d'Emma » (élision devant une voyelle). */
const deName = (name: string) => (/^[aeiouyàâäéèêëîïôöùûü]/i.test(name) ? `d'${name}` : `de ${name}`);
/** Seuils validés par Nicolas le 16/12 (heures réelles, pas jours ouvrés). */
export const RADAR_THRESHOLDS = Object.freeze({
  requestMs: 24 * H,
  slotFromMs: 24 * H,
  slotToMs: 48 * H,
  /** Durée de réservation d'un créneau proposé (PR #32). */
  slotHoldMs: 48 * H,
  quoteSendFromMs: 24 * H,
  quoteSendToMs: 7 * 24 * H,
  quoteExpiryDays: 3,
  invoiceMs: 48 * H,
  pieceMs: 48 * H,
  suggestionMs: 24 * H,
  actionMs: 48 * H,
});

export interface RadarFacts {
  /** R1 : demandes sans réponse ni devis. */
  requests: { id: string; name: string | null; receivedAt: string }[];
  /** R2 : réponses parties avec un créneau. */
  slots: { requestId: string; name: string | null; slotStartsAt: string; slotEndsAt: string; sentAt: string }[];
  /** R3 : devis signés jamais envoyés. */
  unsentQuotes: { id: string; number: string | null; signedAt: string; clientHasEmail: boolean }[];
  /** R4 : devis signés, pas acceptés, avec une date de fin de validité. */
  expiringQuotes: { id: string; number: string | null; validUntil: string }[];
  /** R5 : missions ouvertes qui touchent aujourd'hui. */
  missionsDue: { id: string; title: string; hasEmail: boolean; scheduledOn: string | null; endsOn: string | null; status: string }[];
  /** R6 : missions terminées, devis accepté, aucune facture. */
  toInvoice: { id: string; title: string; quoteId: string; closedAt: string }[];
  /** R7 : pièces reçues (date du dernier fichier actif). */
  pieces: { id: string; folderId: string; folderTitle: string; receivedAt: string }[];
  /** R8 : propositions du terrain en attente, par mission. */
  suggestions: { missionId: string; title: string; count: number; oldestAt: string }[];
}

export const EMPTY_RADAR_FACTS: RadarFacts = Object.freeze({ requests: [], slots: [], unsentQuotes: [], expiringQuotes: [], missionsDue: [], toInvoice: [], pieces: [], suggestions: [] });

export interface RadarMoment {
  now: Date;
  today: string;
  /** 16 h 30 passées un jour travaillé (R5 seulement). */
  radar: boolean;
  pack: TradePack | null;
  territory: Territory;
}

const WEEKDAY_FR = { MON: "lundi", TUE: "mardi", WED: "mercredi", THU: "jeudi", FRI: "vendredi", SAT: "samedi", SUN: "dimanche" } as const;

/** « aujourd'hui », « demain » ou le jour de la semaine (dans la semaine qui vient). */
function dayWord(date: string, today: string): string {
  if (date === today) return "aujourd'hui";
  if (date === addDays(today, 1)) return "demain";
  return WEEKDAY_FR[weekDayOf(date)];
}

/** « 17 h », « 10 h 30 » à l'heure locale. */
function hourWord(at: Date, territory: Territory): string {
  const m = localMinutes(at, territory);
  const h = Math.floor(m / 60);
  const min = m % 60;
  return min === 0 ? `${h} h` : `${h} h ${String(min).padStart(2, "0")}`;
}

/** Libellé du métier, minuscule ou non, et accord (« Chantier … terminé », « Intervention … terminée »). */
function pack(p: TradePack | null) {
  const l = missionLabel(p);
  const feminine = p === null || p === "INTERVENTION" || p === "COMMANDE";
  const e = feminine ? "e" : "";
  const the = feminine ? (/^[aeiouéè]/i.test(l.singular) ? "l'" : "la ") : /^[aeiouéè]/i.test(l.singular) ? "l'" : "le ";
  return { one: l.singular, many: l.plural.toLowerCase(), oneLower: l.singular.toLowerCase(), e, the };
}

const ago = (now: Date, iso: string) => now.getTime() - new Date(iso).getTime();
const days = (ms: number) => Math.floor(ms / (24 * H));
const list = (label: string, screen: "demandes" | "devis-liste" | "missions" | "dossiers"): HomeAction => ({ label, to: { screen } });
const many = (title: HomeText, action: HomeAction) => ({ title, action });

/** Candidats de cartes du radar (R1 à R8), dans l'ordre des détecteurs. */
export function radarCandidates(f: RadarFacts, m: RadarMoment): HomeCandidate[] {
  const T = RADAR_THRESHOLDS;
  const p = pack(m.pack);
  const out: HomeCandidate[] = [];
  const base = { tone: "pending" as const, hideable: true };

  // R5 — dernier jour d'une mission encore ouverte, après 16 h 30.
  if (m.radar)
    for (const x of f.missionsDue) {
      if (!(x.status === "A_FAIRE" || x.status === "COMMENCEE") || (x.endsOn ?? x.scheduledOn) !== m.today) continue;
      out.push({
        ...base,
        family: "MISSION_DU_JOUR",
        subjects: [`mission:${x.id}`],
        title: [`${p.one} « ${x.title} » pas terminé${p.e} aujourd'hui`],
        action: x.hasEmail ? { label: "Prévenir le client", to: { screen: "prevenir", missionId: x.id } } : { label: `Voir ${p.the}${p.oneLower}`, to: { screen: "mission", id: x.id } },
        // Souvent fini mais pas coché à 16 h 30 : accès direct à la fiche (Nicolas, 16/12).
        ...(x.hasEmail ? { link: { label: `Voir ${p.the}${p.oneLower}`, to: { screen: "mission" as const, id: x.id } } } : {}),
        many: many([{ n: [`${p.oneLower} pas terminé${p.e} aujourd'hui`, `${p.many} pas terminé${p.e}s aujourd'hui`] }], list("Voir", "missions")),
      });
    }

  // R1 — demande sans réponse depuis 24 h.
  for (const x of f.requests) {
    const age = ago(m.now, x.receivedAt);
    if (age < T.requestMs) continue;
    const d = days(age);
    out.push({
      ...base,
      family: "DEMANDES",
      subjects: [`request:${x.id}`],
      title: [`Demande${x.name ? ` ${deName(x.name)}` : ""} sans réponse depuis ${d} jour${d > 1 ? "s" : ""}`],
      action: { label: "Répondre", to: { screen: "demande", id: x.id } },
      many: many([{ n: ["demande sans réponse", "demandes sans réponse"] }], list("Voir", "demandes")),
    });
  }

  // R2 — créneau proposé il y a 24 à 48 h, toujours sans suite.
  for (const x of f.slots) {
    const age = ago(m.now, x.sentAt);
    const ends = new Date(x.slotEndsAt).getTime();
    // Créneau déjà passé : plus rien à libérer (revue Fable n° 3) ; sinon libéré à 48 h ou à sa fin si plus tôt.
    if (age < T.slotFromMs || age >= T.slotToMs || !(ends > m.now.getTime())) continue;
    const release = new Date(Math.min(new Date(x.sentAt).getTime() + T.slotHoldMs, ends));
    out.push({
      ...base,
      family: "CRENEAU",
      subjects: [`request:${x.requestId}`],
      title: [`Créneau proposé${x.name ? ` à ${x.name}` : ""} : libéré ${dayWord(localDate(release, m.territory), m.today)} à ${hourWord(release, m.territory)} sans réponse`],
      action: { label: "Voir la demande", to: { screen: "demande", id: x.requestId } },
      many: many([{ n: ["créneau proposé sans réponse", "créneaux proposés sans réponse"] }], list("Voir", "demandes")),
    });
  }

  // R6 — terminé depuis 2 jours, devis accepté, pas de facture.
  for (const x of f.toInvoice) {
    if (ago(m.now, x.closedAt) < T.invoiceMs) continue;
    out.push({
      ...base,
      family: "A_FACTURER",
      subjects: [`mission:${x.id}`],
      title: [`${p.one} « ${x.title} » terminé${p.e}, pas encore facturé${p.e}`],
      action: { label: "Préparer la facture", to: { screen: "facturer", missionId: x.id, quoteId: x.quoteId } },
      many: many([{ n: [`${p.oneLower} terminé${p.e}, pas encore facturé${p.e}`, `${p.many} terminé${p.e}s, pas encore facturé${p.e}s`] }], list("Voir", "missions")),
    });
  }

  // R3 — devis signé depuis 24 h à 7 jours, client joignable par email, jamais envoyé.
  for (const x of f.unsentQuotes) {
    const age = ago(m.now, x.signedAt);
    if (!x.clientHasEmail || age < T.quoteSendFromMs || age > T.quoteSendToMs) continue;
    out.push({
      ...base,
      family: "DEVIS",
      subjects: [`quote:${x.id}`],
      title: [`Devis ${x.number ?? ""} signé, pas encore envoyé`.replace("Devis  ", "Devis ")],
      action: { label: "Envoyer", to: { screen: "envoyer-devis", id: x.id } },
      many: many([{ n: ["devis signé, pas encore envoyé", "devis signés, pas encore envoyés"] }], list("Voir", "devis-liste")),
    });
  }

  // R4 — devis bientôt plus valable (0 à 3 jours).
  const last = addDays(m.today, T.quoteExpiryDays);
  for (const x of f.expiringQuotes) {
    if (x.validUntil < m.today || x.validUntil > last) continue;
    out.push({
      ...base,
      family: "DEVIS",
      subjects: [`quote:${x.id}`],
      title: [`Devis ${x.number ?? ""} : plus valable après ${dayWord(x.validUntil, m.today)}`.replace("Devis  ", "Devis ")],
      action: { label: "Voir le devis", to: { screen: "devis", id: x.id } },
      many: many([{ n: ["devis bientôt plus valable", "devis bientôt plus valables"] }], list("Voir", "devis-liste")),
    });
  }

  // R7 — pièce reçue depuis 2 jours, pas regardée.
  for (const x of f.pieces) {
    if (ago(m.now, x.receivedAt) < T.pieceMs) continue;
    out.push({
      ...base,
      family: "PIECE",
      subjects: [`piece:${x.id}`],
      title: [`${x.folderTitle} : 1 pièce reçue à regarder`],
      action: { label: "Voir le dossier", to: { screen: "dossier", id: x.folderId } },
      many: many([{ n: ["pièce reçue à regarder", "pièces reçues à regarder"] }], list("Voir", "dossiers")),
    });
  }

  // R8 — proposition du terrain qui dort depuis 24 h.
  for (const x of f.suggestions) {
    if (x.count < 1 || ago(m.now, x.oldestAt) < T.suggestionMs) continue;
    out.push({
      ...base,
      family: "TERRAIN",
      subjects: [`mission:${x.missionId}`],
      count: x.count,
      title: [`${p.one} « ${x.title} » : ${x.count} remontée${x.count > 1 ? "s" : ""} du terrain à regarder`],
      action: { label: `Voir ${p.the}${p.oneLower}`, to: { screen: "mission", id: x.missionId } },
      many: many([{ n: ["remontée du terrain à regarder", "remontées du terrain à regarder"] }], list("Voir", "missions")),
    });
  }
  return out;
}

/**
 * Carte « actions à valider » (existante) avec R9 : les actions qui attendent depuis 48 h sont signalées dans le titre.
 */
export function actionsCandidate(actions: readonly { id: string; createdAt: string }[], now: Date): HomeCandidate {
  // « depuis » calculé sur les actions qui restent après masquage (revue Fable n° 2).
  const old = actions.filter((a) => ago(now, a.createdAt) >= RADAR_THRESHOLDS.actionMs).map((a) => ({ subject: `action:${a.id}`, days: days(ago(now, a.createdAt)) }));
  const title: HomeText = [{ n: ["action à valider", "actions à valider"] }];
  if (old.length > 0) title.push({ since: old });
  return {
    family: "ACTIONS",
    subjects: actions.map((a) => `action:${a.id}`),
    tone: "pending",
    title,
    text: "Rien ne part sans votre accord.",
    action: { label: "Voir", to: { screen: "actions" } },
    hideable: true,
  };
}
