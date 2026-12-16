import { describe, expect, it } from "vitest";
import { HOME_FAMILY_ORDER, homeTextPlain, pickHomeCards, type HomeCandidate } from "../heartbeat/home.js";
import { CONSERVATION_MANY_TITLE, conservationCandidates } from "./home.js";

const line = (kind: "PHOTOS" | "VOCAUX" | "DOSSIER" | "DOCUMENT", id: string, count = 1) => ({ kind, id, count, dueOn: "2027-01-10", label: "Payet" });

describe("carte d'accueil des avis de conservation", () => {
  it("se range juste après les taux", () => {
    expect(HOME_FAMILY_ORDER.indexOf("CONSERVATION")).toBe(HOME_FAMILY_ORDER.indexOf("TAUX") + 1);
  });

  it("un seul élément : ouvre sa fiche ; plusieurs : l'écran « Ce qui sera effacé »", () => {
    const [photos, dossier, doc, many] = conservationCandidates(
      [
        { id: "n1", purgeOn: "2027-01-15", lines: [line("PHOTOS", "m1", 12)] },
        { id: "n2", purgeOn: "2027-01-15", lines: [line("DOSSIER", "f1")] },
        { id: "n3", purgeOn: "2027-01-15", lines: [line("DOCUMENT", "d1")] },
        { id: "n4", purgeOn: "2027-01-15", lines: [line("PHOTOS", "m1"), line("VOCAUX", "m1")] },
      ],
      "CHANTIER",
    );
    expect(photos).toMatchObject({ family: "CONSERVATION", subjects: ["avis:n1"], tone: "pending", hideable: true, action: { label: "Voir", to: { screen: "mission", id: "m1" } } });
    expect(homeTextPlain(photos!.title)).toBe("12 photos du chantier « Payet » seront effacées le 15 janvier.");
    expect(dossier?.action).toEqual({ label: "Voir", to: { screen: "dossier", id: "f1" } });
    expect(doc?.action).toEqual({ label: "Voir", to: { screen: "a-effacer" } });
    expect(many?.action).toEqual({ label: "Voir", to: { screen: "a-effacer" } });
    expect(homeTextPlain(many!.title)).toBe("2 éléments anciens seront effacés le 15 janvier.");
  });

  it("avis sans élément affichable : pas de carte ; deux avis : une seule carte, titre commun ; masquable par avis", () => {
    expect(conservationCandidates([{ id: "n0", purgeOn: "2027-01-15", lines: [] }], null)).toEqual([]);
    const cs = conservationCandidates(
      [
        { id: "n1", purgeOn: "2027-01-15", lines: [line("PHOTOS", "m1")] },
        { id: "n2", purgeOn: "2027-01-22", lines: [line("DOSSIER", "f1")] },
      ],
      null,
    );
    const taux: HomeCandidate = { family: "TAUX", subjects: [], tone: "pending", hideable: true, title: ["Confirmer vos taux"], action: { label: "Voir", to: { screen: "taux" } } };
    const { cards } = pickHomeCards([...cs, taux], []);
    expect(cards.map((c) => c.family)).toEqual(["TAUX", "CONSERVATION"]);
    expect(homeTextPlain(cards[1]!.title)).toBe(CONSERVATION_MANY_TITLE);
    expect(cards[1]!.action).toEqual({ label: "Voir", to: { screen: "a-effacer" } });
    const hidden = pickHomeCards(cs, [{ family: "CONSERVATION", subject: "avis:n1" }]).cards;
    expect(hidden.map((c) => c.subjects)).toEqual([["avis:n2"]]);
  });
});

describe("conseil pour garder (revue Fable, petit 4)", () => {
  it("rouvrir seulement quand l'avis contient des photos ou des vocaux", async () => {
    const { keepAdvice } = await import("./conservation.js");
    expect(keepAdvice([{ kind: "PHOTOS" }], "COMMANDE")).toBe("Pour les garder, enregistrez-les sur votre ordinateur avant cette date, ou rouvrez la commande concernée.");
    expect(keepAdvice([{ kind: "DOSSIER" }, { kind: "DOCUMENT" }], "CHANTIER")).toBe("Pour les garder, enregistrez-les sur votre ordinateur avant cette date.");
  });
});
