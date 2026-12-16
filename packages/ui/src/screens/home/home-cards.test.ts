import { describe, expect, it } from "vitest";
import { homeTextPlain, type HomeCandidate, type HomeDto, type OnboardingState } from "@timbak/shared";
import { existingCandidates, homeRefreshDelay, homeView, refreshedView, type ExistingFacts } from "./home-cards.js";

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
  conservation: [],
  ...h,
});

describe("avis de conservation sur l'accueil (ADR-048)", () => {
  it("carte après les taux, ouvre la mission s'il n'y a qu'un élément", () => {
    const v = homeView(
      { ...none, onboarding: onboarding({ taxes: null }) },
      home({ conservation: [{ id: "n1", purgeOn: "2027-01-15", lines: [{ kind: "PHOTOS", id: "m1", count: 3, dueOn: "2027-01-10", label: "Payet" }] }] }),
      "CHANTIER",
    );
    expect(v.cards.map((c) => c.family)).toEqual(["TAUX", "CONSERVATION"]);
    expect(homeTextPlain(v.cards[1]!.title)).toBe("3 photos du chantier « Payet » seront effacées le 15 janvier.");
    expect(v.cards[1]!.action).toEqual({ label: "Voir", to: { screen: "mission", id: "m1" } });
  });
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
    expect(v.line).toBe("Aujourd'hui : 1 action à valider, 1 demande à traiter, 4 autres points à regarder.");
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

describe("blocages qui reviennent quand ils changent (revue Fable n° 4)", () => {
  it("facture refusée masquée : une 2e facture refusée fait revenir la carte, qui ouvre cette facture", () => {
    const one = { ...none, refused: { labels: ["REJETEE" as const], firstId: "f1", ids: ["f1"] } };
    const hidden = [{ family: "FACTURES_REFUSEES" as const, subject: "invoice:f1" }];
    expect(homeView(one, home({ hidden }), null).cards).toEqual([]);
    const two = { ...none, refused: { labels: ["REJETEE" as const, "REFUSEE" as const], firstId: "f1", ids: ["f1", "f2"] } };
    const v = homeView(two, home({ hidden }), null);
    expect(titles(v.cards)).toEqual(["1 facture refusée par un client"]);
    expect(v.cards[0]?.action).toEqual({ label: "Voir", to: { screen: "facture", id: "f2" } });
    // Rien de masqué : le titre d'avant, mot pour mot.
    expect(titles(homeView(two, home(), null).cards)).toEqual(["2 factures refusées ou rejetées"]);
  });

  it("déclaration masquée : elle revient si elle se bloque", () => {
    const reports = (r: object) => ({ ...none, reports: r as never });
    const tva = reports({ state: "RYTHME_TVA", blockedBy: null });
    const sub = homeView(tva, home(), null).cards[0]!.subjects;
    const hidden = sub.map((subject) => ({ family: "DECLARATION" as const, subject }));
    expect(homeView(tva, home({ hidden }), null).cards).toEqual([]);
    const v = homeView(reports({ state: "BLOQUE", blockedBy: "EN_RETARD" }), home({ hidden }), null);
    expect(titles(v.cards)).toEqual(["Une déclaration est en retard"]);
  });
});

describe("rechargement", () => {
  it("à la prochaine bascule, jamais avant 60 s, 5 min sans bascule", () => {
    expect(homeRefreshDelay(home())).toBe(6.5 * 3600_000);
    expect(homeRefreshDelay(home({ nextBoundary: "2026-12-16T09:00:10.000Z" }))).toBe(60_000);
    expect(homeRefreshDelay(home({ nextBoundary: null }))).toBe(300_000);
    expect(homeRefreshDelay(null)).toBe(300_000);
  });

  it("temps déjà passé retranché (retour de « Mes points du jour », relecture ratée) — revue Fable n° 12", () => {
    expect(homeRefreshDelay(home(), 6 * 3600_000)).toBe(0.5 * 3600_000);
    expect(homeRefreshDelay(home(), 7 * 3600_000)).toBe(60_000);
  });

  it("relecture : lecture ratée gardée, écran quitté ou hors ligne jamais touché (revue Fable n° 5)", () => {
    const acc = { name: "accueil" as const, actionsToApprove: 2, newRequests: 1, home: home() };
    const fresh = home({ serverNow: "2026-12-16T10:00:00.000Z" });
    // Tout relu.
    expect(refreshedView(acc, { home: fresh, actionsToApprove: 0, newRequests: 3 })).toEqual({ ...acc, home: fresh, actionsToApprove: 0, newRequests: 3 });
    // /home en panne (500) : on reste sur l'accueil, avec l'ancien home ; le reste est mis à jour.
    expect(refreshedView(acc, { home: null, actionsToApprove: 1, newRequests: null })).toEqual({ ...acc, actionsToApprove: 1 });
    // La personne est partie sur un autre écran pendant la lecture : pas de retour forcé.
    const other = { name: "devis" as const };
    expect(refreshedView(other, { home: fresh, actionsToApprove: 0, newRequests: 0 })).toBe(other);
    // Accueil hors ligne : jamais rempli.
    const off = { ...acc, offlineSince: 1 };
    expect(refreshedView(off, { home: fresh, actionsToApprove: 0, newRequests: 0 })).toBe(off);
    // « Mes points du jour » : l'accueil derrière est mis à jour, l'écran reste.
    const mp = { name: "mes-points" as const, from: acc };
    expect(refreshedView(mp, { home: fresh, actionsToApprove: 5, newRequests: null })).toEqual({ name: "mes-points", from: { ...acc, home: fresh, actionsToApprove: 5 } });
  });
});
