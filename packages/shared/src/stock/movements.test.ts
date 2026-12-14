import { describe, expect, it } from "vitest";
import { applyMovement, deltaSignsValid, movementDeltas, sellable, STOCK_MOVEMENT_KINDS } from "./movements.js";
import { stockStatus } from "./status.js";

const L = (physicalMilli: number, reservedMilli: number) => ({ physicalMilli, reservedMilli });

describe("movementDeltas — table de la conception §5", () => {
  it("réception : + en stock", () => {
    expect(movementDeltas("RECEPTION", 10_000, L(5_000, 0))).toEqual({ physicalDelta: 10_000, reservedDelta: 0 });
  });
  it("recompte : écart = compté − en stock", () => {
    expect(movementDeltas("RECOMPTE", 8_000, L(10_000, 3_000))).toEqual({ physicalDelta: -2_000, reservedDelta: 0 });
    expect(movementDeltas("RECOMPTE", 12_000, L(10_000, 0))).toEqual({ physicalDelta: 2_000, reservedDelta: 0 });
    expect(movementDeltas("RECOMPTE", 0, L(10_000, 0))).toEqual({ physicalDelta: -10_000, reservedDelta: 0 });
    expect(movementDeltas("RECOMPTE", 10_000, L(10_000, 0))).toEqual({ physicalDelta: 0, reservedDelta: 0 });
  });
  it("recompte négatif refusé", () => {
    expect(movementDeltas("RECOMPTE", -1, L(0, 0))).toEqual({ error: "RECOMPTE_NEGATIF" });
  });
  it("réservation : + réservé, même au-delà du stock (choix de Nicolas)", () => {
    expect(movementDeltas("RESERVATION", 15_000, L(12_000, 0))).toEqual({ physicalDelta: 0, reservedDelta: 15_000 });
  });
  it("libération : − réservé, jamais plus que réservé", () => {
    expect(movementDeltas("LIBERATION", 3_000, L(10_000, 3_000))).toEqual({ physicalDelta: 0, reservedDelta: -3_000 });
    expect(movementDeltas("LIBERATION", 3_001, L(10_000, 3_000))).toEqual({ error: "LIBERATION_TROP_GRANDE" });
  });
  it("sortie réservée : − en stock et − réservé, jamais plus que réservé", () => {
    expect(movementDeltas("SORTIE_RESERVEE", 2_000, L(10_000, 3_000))).toEqual({ physicalDelta: -2_000, reservedDelta: -2_000 });
    expect(movementDeltas("SORTIE_RESERVEE", 4_000, L(10_000, 3_000))).toEqual({ error: "SORTIE_TROP_GRANDE" });
  });
  it("sortie directe : − en stock, même sous zéro", () => {
    expect(movementDeltas("SORTIE_DIRECTE", 5_000, L(2_000, 0))).toEqual({ physicalDelta: -5_000, reservedDelta: 0 });
  });
  it("retour client (avoir) : + en stock, réservé inchangé", () => {
    expect(movementDeltas("RETOUR_CLIENT", 1_000, L(-2_000, 3_000))).toEqual({ physicalDelta: 1_000, reservedDelta: 0 });
    expect(deltaSignsValid("RETOUR_CLIENT", 1_000, 0)).toBe(true);
    expect(deltaSignsValid("RETOUR_CLIENT", 1_000, 1_000)).toBe(false);
    expect(deltaSignsValid("RETOUR_CLIENT", -1_000, 0)).toBe(false);
  });
  it("quantité nulle, négative ou non entière refusée (sauf recompte à 0)", () => {
    for (const kind of STOCK_MOVEMENT_KINDS.filter((k) => k !== "RECOMPTE")) {
      expect(movementDeltas(kind, 0, L(10_000, 10_000))).toEqual({ error: "QUANTITE_INVALIDE" });
      expect(movementDeltas(kind, -1, L(10_000, 10_000))).toEqual({ error: "QUANTITE_INVALIDE" });
      expect(movementDeltas(kind, 1.5, L(10_000, 10_000))).toEqual({ error: "QUANTITE_INVALIDE" });
    }
    expect(movementDeltas("RECOMPTE", 1.5, L(0, 0))).toEqual({ error: "QUANTITE_INVALIDE" });
  });
  it("quantité au-delà de la borne refusée", () => {
    expect(movementDeltas("RECEPTION", 1_000_000_001, L(0, 0))).toEqual({ error: "QUANTITE_INVALIDE" });
  });
  it("solde résultant hors bornes refusé", () => {
    expect(movementDeltas("RECEPTION", 1_000_000_000, L(1_000_000_000, 0))).toEqual({ error: "SOLDE_HORS_BORNES" });
  });
  it("chaque résultat valide respecte les signes contrôlés par la base", () => {
    const level = L(10_000, 5_000);
    for (const kind of STOCK_MOVEMENT_KINDS) {
      const d = movementDeltas(kind, 1_000, level);
      if ("error" in d) throw new Error(kind);
      expect(deltaSignsValid(kind, d.physicalDelta, d.reservedDelta)).toBe(true);
    }
  });
});

describe("deltaSignsValid — miroir du contrôle SQL", () => {
  it("refuse les combinaisons interdites", () => {
    expect(deltaSignsValid("RECEPTION", -1, 0)).toBe(false);
    expect(deltaSignsValid("RECEPTION", 1, 1)).toBe(false);
    expect(deltaSignsValid("RECOMPTE", 5, 1)).toBe(false);
    expect(deltaSignsValid("RECOMPTE", -5, 0)).toBe(true);
    expect(deltaSignsValid("RESERVATION", 1, 1)).toBe(false);
    expect(deltaSignsValid("LIBERATION", 0, 1)).toBe(false);
    expect(deltaSignsValid("SORTIE_RESERVEE", -1, -2)).toBe(false);
    expect(deltaSignsValid("SORTIE_DIRECTE", -1, -1)).toBe(false);
  });
});

describe("sellable et applyMovement", () => {
  it("disponible = en stock − réservé", () => {
    expect(sellable(L(15_000, 3_000))).toBe(12_000);
    expect(sellable(L(0, 0))).toBe(0);
    expect(sellable(L(2_000, 5_000))).toBe(-3_000);
    expect(sellable(L(-1_000, 0))).toBe(-1_000);
    expect(sellable(L(1_000_000_000, 1_000_000_000))).toBe(0);
  });
  it("applique les écarts", () => {
    expect(applyMovement(L(10_000, 3_000), { physicalDelta: -2_000, reservedDelta: -2_000 })).toEqual(L(8_000, 1_000));
  });
});

describe("stockStatus", () => {
  it("disponible, épuisé, à commander, à vérifier", () => {
    expect(stockStatus(L(15_000, 3_000))).toEqual({ state: "DISPONIBLE" });
    expect(stockStatus(L(3_000, 3_000))).toEqual({ state: "EPUISE" });
    expect(stockStatus(L(0, 0))).toEqual({ state: "EPUISE" });
    expect(stockStatus(L(12_000, 15_000))).toEqual({ state: "A_COMMANDER", missingMilli: 3_000 });
    expect(stockStatus(L(-1_000, 0))).toEqual({ state: "A_VERIFIER" });
    expect(stockStatus(L(-1_000, 5_000))).toEqual({ state: "A_VERIFIER" });
  });
});
