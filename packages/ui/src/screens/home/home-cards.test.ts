import { describe, expect, it } from "vitest";
import { homeTextPlain, type HomeCandidate, type HomeDto, type OnboardingState } from "@timbak/shared";
import { existingCandidates, homeRefreshDelay, homeView, type ExistingFacts } from "./home-cards.js";

const none: ExistingFacts = { onboarding: null, actionsToApprove: 0, micro: null, refused: null, missingEmail: null, reports: null, toReview: 0, toMatch: 0, newRequests: 0, budget: null };
const onboarding = (o: Partial<OnboardingState>) => ({ taxes: {}, taxesStale: false, taxesIncomplete: false, signature: {}, ...o }) as unknown as OnboardingState;

const home = (h: Partial<HomeDto> = {}): HomeDto => ({
  today: "2026-12-16",
  timeZone: "Europe/Paris",
  workingDay: true,
  briefing: true,
  radar: false,
  nextBoundary: "2026-12-16T15:30:00.000Z",
  serverNow: "2026-12-16T09:00:00.000Z",
  missionsToday: 0,
  pendingActions: [],
  newRequestIds: [],
  radarCandidates: [],
  agendaStale: null,
  hidden: [],
  ...h,
});

const titles = (cs: HomeCandidate[]) => cs.map((c) => homeTextPlain(c.title, c.count ?? 1));

describe("cartes d'avant, mot pour mot", () => {
  it("garde titres, textes, boutons et couleurs", () => {
    const cs = existingCandidates(
      {
        ...none,
        onboarding: onboarding({ signature: null, taxesStale: true }),
        actionsToApprove: 2,
        refused: { labels: ["REJETEE"], firstId: "f1" },
        missingEmail: { count: 1, firstClientId: "c1" },
        toReview: 1,
        toMatch: 3,
        newRequests: 2,
      },
      null,
    );
    expect(titles(cs)).toEqual([
      "2 actions à valider",
      "1 facture rejetée par la plateforme",
      "2 nouvelles demandes",
      "1 relance attend l'email du client",
      "1 facture fournisseur à regarder",
      "3 virements à pointer",
      "Vos taux ont changé, vérifiez-les",
      "Enregistrer votre signature",
    ]);
    const byFamily = Object.fromEntries(cs.map((c) => [c.family, c]));
    expect(byFamily.ACTIONS?.text).toBe("Rien ne part sans votre accord.");
    expect(byFamily.FACTURES_REFUSEES?.tone).toBe("warning");
    expect(byFamily.TAUX?.action).toEqual({ label: "Vérifier mes taux", to: { screen: "taux" } });
    expect(byFamily.SIGNATURE?.text).toBe("Vous pourrez signer vos devis en un clic.");
    expect(byFamily.RELANCE_EMAIL?.action.label).toBe("Compléter");
  });

  it("déclaration URSSAF : neutre au-delà de 7 jours, montant à part", () => {
    const micro = (dueOn: string) => ({
      today: "2026-12-16",
      thresholds: null,
      declaration: { ended: true, declared: false, period: { dueOn }, figures: { caByActivity: [{ roundedEuros: 1200 }] } },
    });
    const far = existingCandidates({ ...none, micro: micro("2027-01-31") as never }, null)[0]!;
    expect(far.tone).toBe("neutral");
    expect(far.title[0]).toBe("Déclaration URSSAF : ");
    expect(far.title[1]).toHaveProperty("amount");
    const soon = existingCandidates({ ...none, micro: micro("2026-12-20") as never }, null)[0]!;
    expect(soon.tone).toBe("pending");
  });

  it("TVA majorée : jamais masquable, en tête", () => {
    const micro = { today: "2026-12-16", declaration: null, thresholds: { chargesVat: false, lastYearExceeded: [], gauges: [{ family: "TVA", level: "DEPASSE_MAJORE" }] } };
    const v = homeView({ ...none, micro: micro as never, onboarding: onboarding({ signature: null }) }, home({ hidden: [{ family: "TVA_MAJOREE", subject: "TVA_MAJOREE" }] }), null);
    expect(v.cards[0]?.family).toBe("TVA_MAJOREE");
    expect(v.cards[0]?.hideable).toBe(false);
  });
});

describe("fusion avec le radar", () => {
  const r1: HomeCandidate = {
    family: "DEMANDES",
    subjects: ["request:a"],
    tone: "pending",
    hideable: true,
    title: ["Demande de Mme Durand sans réponse depuis 2 jours"],
    action: { label: "Répondre", to: { screen: "demande", id: "a" } },
  };

  it("une demande en retard donne le titre du radar, sans doublon", () => {
    const v = homeView(none, home({ newRequestIds: ["a"], radarCandidates: [r1] }), null);
    expect(v.cards).toHaveLength(1);
    expect(titles(v.cards)).toEqual(["Demande de Mme Durand sans réponse depuis 2 jours"]);
  });

  it("R1 masqué : les autres nouvelles demandes restent, comptées sans elle", () => {
    const v = homeView(none, home({ newRequestIds: ["a", "b", "c"], radarCandidates: [r1], hidden: [{ family: "DEMANDES", subject: "request:a" }] }), null);
    expect(titles(v.cards)).toEqual(["2 nouvelles demandes"]);
  });

  it("3 cartes au plus, le reste dans « more », ligne du briefing sur tout", () => {
    const v = homeView(
      { ...none, onboarding: onboarding({ signature: null, taxes: null }), toMatch: 1, toReview: 1 },
      home({ pendingActions: [{ id: "x", createdAt: "2026-12-16T08:00:00.000Z" }], newRequestIds: ["a"] }),
      null,
    );
    expect(v.cards).toHaveLength(3);
    expect(v.more.length).toBe(3);
    expect(v.line).toBe("Aujourd'hui : 1 action à valider, 1 demande à traiter.");
  });

  it("hors briefing : pas de ligne", () => {
    expect(homeView(none, home({ briefing: false }), null).line).toBeNull();
    expect(homeView(none, null, null).line).toBeNull();
  });

  it("agenda non lu : carte « Voir mon planning »", () => {
    const v = homeView(none, home({ agendaStale: { label: "Agenda Google", since: "2026-12-16T05:00:00.000Z" } }), null);
    expect(v.cards[0]?.family).toBe("AGENDA");
    expect(v.cards[0]?.action.label).toBe("Voir mon planning");
  });
});

describe("rechargement", () => {
  it("à la prochaine bascule, jamais avant 60 s, 5 min sans bascule", () => {
    expect(homeRefreshDelay(home())).toBe(6.5 * 3600_000);
    expect(homeRefreshDelay(home({ nextBoundary: "2026-12-16T09:00:10.000Z" }))).toBe(60_000);
    expect(homeRefreshDelay(home({ nextBoundary: null }))).toBe(300_000);
    expect(homeRefreshDelay(null)).toBe(300_000);
  });
});
