import {
  actionsCandidate,
  briefingLine,
  conservationCandidates,
  formatIsoDate,
  pickHomeCards,
  type AiBudgetDto,
  type HomeCandidate,
  type HomeDto,
  type OnboardingState,
  type ReportsOverviewDto,
  type TradePack,
} from "@timbak/shared";
import type { MicroHome, MissingEmailHome, RefusedHome } from "../Accueil.js";
import { refusedCardTitle } from "../einvoice/outgoing-label.js";
import { homeReportCard } from "../einvoice/report-label.js";
import { REMINDERS_MISSING_EMAIL_TITLE } from "../invoices/reminder-label.js";
import { daysUntil, dueLabel, euros } from "../micro/micro-label.js";
import { agendaStaleLabel } from "../planning/planning-text.js";

/*
 * Accueil (T4.2, ADR-046) : les 14 cartes d'avant deviennent des candidats, mot pour mot (titres, textes, boutons,
 * couleurs), puis passent avec ceux du radar par la même règle (`pickHomeCards`).
 */

export interface ExistingFacts {
  onboarding: OnboardingState | null;
  actionsToApprove: number;
  micro: MicroHome | null;
  refused: RefusedHome | null;
  missingEmail: MissingEmailHome | null;
  reports: ReportsOverviewDto | null;
  toReview: number;
  toMatch: number;
  newRequests: number;
  /** Budget déjà filtré par le « Compris » de l'appareil. */
  budget: AiBudgetDto | null;
}

const base = { tone: "pending" as const, hideable: true };
const plural = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`);

/** Les cartes d'avant, dans leur ordre ; `home` (s'il est là) donne les identifiants des actions et des demandes. */
export function existingCandidates(x: ExistingFacts, home: HomeDto | null): HomeCandidate[] {
  const out: HomeCandidate[] = [];
  const o = x.onboarding;
  const m = x.micro;
  if (m?.thresholds?.gauges.some((g) => g.family === "TVA" && g.level === "DEPASSE_MAJORE"))
    out.push({
      family: "TVA_MAJOREE",
      subjects: [],
      tone: "warning",
      hideable: false,
      title: ["Vous devez facturer la TVA dès aujourd'hui"],
      text: "Votre chiffre d'affaires a dépassé la limite de la franchise de TVA.",
      action: { label: "Passer à « je facture la TVA »", to: { screen: "taux" } },
    });
  if (m?.thresholds && !m.thresholds.chargesVat && m.thresholds.lastYearExceeded.some((g) => g.family === "TVA"))
    out.push({
      ...base,
      family: "TVA_AN_DERNIER",
      subjects: [],
      title: ["Seuil de TVA dépassé l'an dernier"],
      text: "Vous facturez la TVA depuis le 1er janvier.",
      action: { label: "Passer à « je facture la TVA »", to: { screen: "taux" } },
    });
  if (home && home.pendingActions.length > 0) out.push(actionsCandidate(home.pendingActions, new Date(home.serverNow)));
  else if (!home && x.actionsToApprove > 0)
    out.push({
      ...base,
      family: "ACTIONS",
      subjects: [],
      title: [plural(x.actionsToApprove, "action à valider", "actions à valider")],
      text: "Rien ne part sans votre accord.",
      action: { label: "Voir", to: { screen: "actions" } },
    });
  const r = x.refused;
  if (r && r.labels.length > 0) {
    const text = "Corrigez-la par un avoir et une nouvelle facture.";
    if (r.ids && r.ids.length === r.labels.length) {
      // Une facture par sujet ; plusieurs restent → le titre d'avant (« N factures refusées… »), recompté après masquage.
      const byClient = r.labels.every((l) => l === "REFUSEE");
      const many = { title: [{ n: byClient ? (["facture refusée par un client", "factures refusées par des clients"] as const) : (["facture refusée ou rejetée", "factures refusées ou rejetées"] as const) }], text, action: { label: "Voir", to: { screen: "factures-refusees" as const } } };
      r.ids.forEach((id, i) =>
        out.push({ family: "FACTURES_REFUSEES", subjects: [`invoice:${id}`], tone: "warning", hideable: true, title: [refusedCardTitle([r.labels[i]!])], text, action: { label: "Voir", to: { screen: "facture", id } }, many }),
      );
    } else
      out.push({ family: "FACTURES_REFUSEES", subjects: [], tone: "warning", hideable: true, count: r.labels.length, title: [refusedCardTitle(r.labels)], text, action: { label: "Voir", to: { screen: "factures-refusees" } } });
  }
  if (home && home.newRequestIds.length > 0)
    out.push({ ...base, family: "DEMANDES", subjects: home.newRequestIds.map((id) => `request:${id}`), title: [{ n: ["nouvelle demande", "nouvelles demandes"] }], action: { label: "Voir", to: { screen: "demandes" } } });
  else if (!home && x.newRequests > 0)
    out.push({ ...base, family: "DEMANDES", subjects: [], title: [plural(x.newRequests, "nouvelle demande", "nouvelles demandes")], action: { label: "Voir", to: { screen: "demandes" } } });
  if (x.missingEmail && x.missingEmail.count > 0)
    out.push({
      ...base,
      family: "RELANCE_EMAIL",
      subjects: [],
      count: x.missingEmail.count,
      title: [REMINDERS_MISSING_EMAIL_TITLE(x.missingEmail.count)],
      text: "Ajoutez son adresse : la relance sera préparée au prochain passage.",
      action: { label: "Compléter", to: { screen: "relance-email" } },
    });
  const rep = homeReportCard(x.reports);
  if (rep)
    out.push({
      family: "DECLARATION",
      // L'état dans le sujet : une déclaration masquée qui se bloque revient (revue Fable n° 4).
      subjects: [`declaration:${x.reports?.state ?? ""}:${x.reports?.state === "BLOQUE" ? (x.reports.blockedBy ?? "") : ""}`],
      tone: x.reports?.state === "BLOQUE" ? "warning" : "pending",
      hideable: true,
      title: [rep.title],
      text: rep.text,
      action: { label: rep.button, to: { screen: "declarations" } },
    });
  if (x.toReview > 0)
    out.push({ ...base, family: "RECUES", subjects: [], count: x.toReview, title: [plural(x.toReview, "facture fournisseur à regarder", "factures fournisseurs à regarder")], action: { label: "Voir", to: { screen: "recues" } } });
  if (x.toMatch > 0) out.push({ ...base, family: "VIREMENTS", subjects: [], count: x.toMatch, title: [plural(x.toMatch, "virement à pointer", "virements à pointer")], action: { label: "Voir", to: { screen: "pointer" } } });
  if (o !== null && (o.taxes === null || o.taxesStale || o.taxesIncomplete))
    out.push({
      ...base,
      family: "TAUX",
      subjects: [],
      title: [o.taxesStale ? "Vos taux ont changé, vérifiez-les" : o.taxesIncomplete ? "Complétez vos taux" : "Confirmer vos taux"],
      text: o.taxesIncomplete && !o.taxesStale ? "Dites-nous à quel rythme vous déclarez à l'URSSAF : vos chiffres en ont besoin." : "Vos devis et vos cotisations ont besoin de taux confirmés par vous.",
      action: { label: o.taxesStale ? "Vérifier mes taux" : o.taxesIncomplete ? "Compléter mes taux" : "Confirmer mes taux", to: { screen: "taux" } },
    });
  const d = m?.declaration;
  if (m && d && d.ended && !d.declared && !("error" in d.figures)) {
    const ca = d.figures.caByActivity.reduce((t, a) => t + a.roundedEuros, 0);
    const soon = daysUntil(m.today, d.period.dueOn) <= 7;
    out.push({
      family: "URSSAF",
      subjects: [],
      tone: soon ? "pending" : "neutral",
      hideable: true,
      title: ["Déclaration URSSAF : ", { amount: euros(ca) }, " à déclarer ", { amount: dueLabel(d.period.dueOn) }],
      action: { label: "Voir", to: { screen: "chiffres", tab: "declarer" } },
    });
  }
  const tva = m?.thresholds?.gauges.find((g) => g.family === "TVA" && (g.level === "PROCHE" || g.level === "DEPASSE_BASE"));
  if (tva)
    out.push({
      ...base,
      family: "SEUIL_TVA",
      subjects: [],
      title:
        tva.level === "DEPASSE_BASE"
          ? ["Seuil de TVA dépassé cette année"]
          : tva.estimatedOn
            ? ["Seuil de TVA : dépassement estimé vers le ", { amount: formatIsoDate(tva.estimatedOn) }]
            : ["Seuil de TVA bientôt atteint"],
      action: { label: "Voir mes seuils", to: { screen: "chiffres", tab: "seuils" } },
    });
  if (x.budget && x.budget.state !== "NORMAL") out.push({ family: "BUDGET", subjects: [], tone: "pending", hideable: false, title: [], action: { label: "Compris", dismissBudget: true } });
  if (o !== null && o.signature === null)
    out.push({
      ...base,
      family: "SIGNATURE",
      subjects: [],
      title: ["Enregistrer votre signature"],
      text: "Vous pourrez signer vos devis en un clic.",
      action: { label: "Enregistrer", to: { screen: "signature" } },
    });
  return out;
}

/** Carte « agenda non lu depuis 2 h » (ADR-044), désormais sur l'accueil. */
export function agendaCandidate(s: { label: string; since: string } | null): HomeCandidate[] {
  return s ? [{ ...base, family: "AGENDA", subjects: [], title: [agendaStaleLabel(s)], action: { label: "Voir mon planning", to: { screen: "planning" } } }] : [];
}

/** Tous les candidats : radar d'abord (R1 donne le titre de la famille des demandes), puis agenda, l'existant, les avis de conservation. */
export function homeCandidates(x: ExistingFacts, home: HomeDto | null, pack: TradePack | null = null): HomeCandidate[] {
  return [...(home?.radarCandidates ?? []), ...agendaCandidate(home?.agendaStale ?? null), ...existingCandidates(x, home), ...conservationCandidates(home?.conservation ?? [], pack)];
}

/** Cartes de l'accueil et ligne du briefing (avant masquage, même ligne pour tous les dirigeants). */
export function homeView(x: ExistingFacts, home: HomeDto | null, pack: TradePack | null, limit = 3): { cards: HomeCandidate[]; more: HomeCandidate[]; line: string | null } {
  const all = homeCandidates(x, home, pack);
  const picked = pickHomeCards(all, home?.hidden ?? [], limit);
  return { ...picked, line: home?.briefing ? briefingLine(all, home.missionsToday, pack) : null };
}

/**
 * Prochain rechargement léger de l'accueil : à la prochaine bascule (07 h 30 / 16 h 30), jamais avant 60 s.
 * `elapsedMs` : temps passé depuis la réception de `home` (retour de « Mes points du jour », relecture ratée).
 */
export function homeRefreshDelay(home: Pick<HomeDto, "nextBoundary" | "serverNow"> | null, elapsedMs = 0): number {
  if (!home?.nextBoundary) return 5 * 60_000;
  return Math.max(60_000, Date.parse(home.nextBoundary) - Date.parse(home.serverNow) - elapsedMs);
}

/** Résultat d'une relecture légère ; `null` = lecture ratée, la valeur affichée est gardée. */
export interface HomeFresh {
  home: HomeDto | null;
  actionsToApprove: number | null;
  newRequests: number | null;
}
interface HomeLike {
  name: "accueil";
  offlineSince?: number | null;
  home?: HomeDto | null;
  actionsToApprove: number;
  newRequests?: number;
}

/**
 * Vue après relecture : l'accueil en ligne (ou celui derrière « Mes points du jour ») reçoit ce qui a été relu ;
 * tout autre écran (la personne est partie entre-temps) et l'accueil hors ligne restent tels quels.
 */
export function refreshedView<V extends { name: string }>(cur: V, f: HomeFresh): V {
  const patch = (v: HomeLike): HomeLike => ({
    ...v,
    ...(f.home ? { home: f.home } : {}),
    ...(f.actionsToApprove !== null ? { actionsToApprove: f.actionsToApprove } : {}),
    ...(f.newRequests !== null ? { newRequests: f.newRequests } : {}),
  });
  if (cur.name === "accueil") {
    const a = cur as unknown as HomeLike;
    return (a.offlineSince == null ? patch(a) : a) as unknown as V;
  }
  if (cur.name === "mes-points") return { ...cur, from: patch((cur as unknown as { from: HomeLike }).from) };
  return cur;
}
