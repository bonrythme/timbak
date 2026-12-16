import { describe, expect, it } from "vitest";
import { briefingLine, HOME_FAMILY_ORDER, homeTextPlain, pickHomeCards, subjectsOf, type HomeCandidate, type HomeFamily } from "./home.js";

const card = (family: HomeFamily, subjects: string[] = [], over: Partial<HomeCandidate> = {}): HomeCandidate => ({
  family,
  subjects,
  tone: "pending",
  title: [`${family} ${subjects.join(",")}`],
  action: { label: "Voir", to: { screen: "actions" } },
  hideable: family !== "TVA_MAJOREE" && family !== "BUDGET",
  ...over,
});
const fams = (cs: readonly HomeCandidate[]) => cs.map((c) => c.family);

describe("choix des cartes de l'accueil", () => {
  it("22 familles, dans l'ordre validé (conservation après les taux, ADR-048)", () => {
    expect(HOME_FAMILY_ORDER).toHaveLength(22);
    expect(HOME_FAMILY_ORDER.slice(0, 7)).toEqual(["TVA_MAJOREE", "TVA_AN_DERNIER", "MISSION_DU_JOUR", "ACTIONS", "FACTURES_REFUSEES", "DEMANDES", "AGENDA"]);
    expect(HOME_FAMILY_ORDER.at(-1)).toBe("SIGNATURE");
  });

  it("sujet vide → la famille sert de sujet", () => {
    expect(subjectsOf(card("TAUX"))).toEqual(["TAUX"]);
    expect(subjectsOf(card("DEMANDES", ["request:1"]))).toEqual(["request:1"]);
  });

  it("5 familles différentes → 3 cartes dans l'ordre + 2 autres points", () => {
    const r = pickHomeCards([card("SIGNATURE"), card("TAUX"), card("ACTIONS", ["action:1"]), card("DEMANDES", ["request:1"]), card("TVA_AN_DERNIER")], []);
    expect(fams(r.cards)).toEqual(["TVA_AN_DERNIER", "ACTIONS", "DEMANDES"]);
    expect(fams(r.more)).toEqual(["TAUX", "SIGNATURE"]);
  });

  it("même sujet en MISSION_DU_JOUR et TERRAIN → seulement MISSION_DU_JOUR", () => {
    const r = pickHomeCards([card("TERRAIN", ["mission:p"]), card("MISSION_DU_JOUR", ["mission:p"])], []);
    expect(fams(r.cards)).toEqual(["MISSION_DU_JOUR"]);
    expect(r.more).toEqual([]);
  });

  it("masqué en MISSION_DU_JOUR → ne redescend pas en TERRAIN", () => {
    const r = pickHomeCards([card("TERRAIN", ["mission:p"]), card("MISSION_DU_JOUR", ["mission:p"])], [{ family: "MISSION_DU_JOUR", subject: "mission:p" }]);
    expect(r.cards).toEqual([]);
  });

  it("2 demandes, une masquée, l'autre traitée → aucune carte ; une nouvelle → la carte revient avec elle seule", () => {
    const hidden = [{ family: "DEMANDES" as const, subject: "request:1" }];
    expect(pickHomeCards([card("DEMANDES", ["request:1"])], hidden).cards).toEqual([]);
    const r = pickHomeCards([card("DEMANDES", ["request:1"]), card("DEMANDES", ["request:3"])], hidden);
    expect(r.cards).toHaveLength(1);
    expect(r.cards[0]!.subjects).toEqual(["request:3"]);
    expect(homeTextPlain(r.cards[0]!.title)).toBe("DEMANDES request:3");
  });

  it("TVA à facturer dès aujourd'hui : jamais masquée", () => {
    const r = pickHomeCards([card("TVA_MAJOREE")], [{ family: "TVA_MAJOREE", subject: "TVA_MAJOREE" }]);
    expect(fams(r.cards)).toEqual(["TVA_MAJOREE"]);
  });

  it("une carte par famille : le premier fourni donne le titre, les sujets sont réunis sans doublon", () => {
    const r = pickHomeCards(
      [
        card("DEMANDES", ["request:1"], { title: ["Demande de Mme Payet sans réponse depuis 2 jours"] }),
        card("DEMANDES", ["request:1", "request:2"], { title: [{ n: ["nouvelle demande", "nouvelles demandes"] }] }),
      ],
      [],
    );
    expect(r.cards).toHaveLength(1);
    expect(r.cards[0]!.subjects).toEqual(["request:1", "request:2"]);
    // Plusieurs candidats de natures différentes : titre commun de la famille.
    expect(homeTextPlain(r.cards[0]!.title)).toBe("2 demandes à traiter");
  });

  it("plusieurs candidats de même nature : leur titre groupé, compté sur ce qui reste", () => {
    const many = { title: [{ n: ["créneau proposé sans réponse", "créneaux proposés sans réponse"] as [string, string] }], action: { label: "Voir", to: { screen: "demandes" as const } } };
    const cs = [card("CRENEAU", ["request:a"], { many }), card("CRENEAU", ["request:b"], { many }), card("CRENEAU", ["request:c"], { many })];
    expect(homeTextPlain(pickHomeCards(cs, []).cards[0]!.title)).toBe("3 créneaux proposés sans réponse");
    // Un masqué : il en reste 2.
    const r = pickHomeCards(cs, [{ family: "CRENEAU", subject: "request:a" }]);
    expect(homeTextPlain(r.cards[0]!.title)).toBe("2 créneaux proposés sans réponse");
    // Deux masqués : le dernier garde son propre titre et son propre geste.
    const one = pickHomeCards(cs, [{ family: "CRENEAU", subject: "request:a" }, { family: "CRENEAU", subject: "request:b" }]);
    expect(homeTextPlain(one.cards[0]!.title)).toBe("CRENEAU request:c");
  });

  it("le compte d'un candidat à plusieurs sujets suit ce qui reste", () => {
    const actions = card("ACTIONS", ["action:1", "action:2", "action:3"], { title: [{ n: ["action à valider", "actions à valider"] }] });
    expect(homeTextPlain(pickHomeCards([actions], []).cards[0]!.title)).toBe("3 actions à valider");
    expect(homeTextPlain(pickHomeCards([actions], [{ family: "ACTIONS", subject: "action:2" }]).cards[0]!.title)).toBe("2 actions à valider");
    expect(homeTextPlain(pickHomeCards([actions], [{ family: "ACTIONS", subject: "action:2" }, { family: "ACTIONS", subject: "action:3" }]).cards[0]!.title)).toBe("1 action à valider");
  });

  it("limite réglable", () => {
    const r = pickHomeCards([card("TAUX"), card("SIGNATURE")], [], 1);
    expect(fams(r.cards)).toEqual(["TAUX"]);
    expect(fams(r.more)).toEqual(["SIGNATURE"]);
  });
});

describe("ligne du briefing", () => {
  it("rien → « Rien à signaler aujourd'hui. »", () => {
    expect(briefingLine([], 0, "CHANTIER")).toBe("Rien à signaler aujourd'hui.");
  });

  it("jamais « Rien à signaler » au-dessus d'une carte : familles sans libellé comptées en points (revue Fable n° 1)", () => {
    expect(briefingLine([card("TAUX"), card("SIGNATURE")], 0, "CHANTIER")).toBe("Aujourd'hui : 2 points à regarder.");
    expect(briefingLine([card("TVA_MAJOREE")], 0, "CHANTIER")).toBe("Aujourd'hui : 1 point à regarder.");
    expect(briefingLine([card("MISSION_DU_JOUR", ["mission:p"])], 1, "CHANTIER")).toBe("Aujourd'hui : 1 chantier, 1 autre point à regarder.");
  });

  it("chantiers du jour d'abord, puis l'ordre unifié, 3 éléments au plus", () => {
    const cs = [
      card("DEMANDES", ["request:1"]),
      card("ACTIONS", ["action:1", "action:2", "action:3"]),
      card("PIECE", ["piece:1"]),
    ];
    expect(briefingLine(cs, 2, "CHANTIER")).toBe("Aujourd'hui : 2 chantiers, 3 actions à valider, 1 demande à traiter.");
    expect(briefingLine(cs, 0, "CHANTIER")).toBe("Aujourd'hui : 3 actions à valider, 1 demande à traiter, 1 pièce à regarder.");
  });

  it("singulier, libellé du métier, factures refusées comptées", () => {
    expect(briefingLine([card("FACTURES_REFUSEES", [], { count: 2 })], 1, "INTERVENTION")).toBe("Aujourd'hui : 1 intervention, 2 factures à corriger.");
    expect(briefingLine([card("A_FACTURER", ["mission:1"])], 0, null)).toBe("Aujourd'hui : 1 mission à facturer.");
    expect(briefingLine([card("TERRAIN", ["mission:1"], { count: 3 }), card("CRENEAU", ["request:1"]), card("DEVIS", ["quote:1"])], 0, "COMMANDE")).toBe(
      "Aujourd'hui : 1 créneau sans réponse, 1 devis à regarder, 3 remontées à regarder.",
    );
  });

  it("calculée avant le masquage, sans doublon entre familles", () => {
    const cs = [card("TERRAIN", ["mission:p"]), card("MISSION_DU_JOUR", ["mission:p"]), card("ACTIONS", ["action:1"])];
    expect(briefingLine(cs, 0, "CHANTIER")).toBe("Aujourd'hui : 1 action à valider, 1 autre point à regarder.");
  });
});
