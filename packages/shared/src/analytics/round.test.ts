import { describe, expect, it } from "vitest";
import { mulDivRound } from "./round.js";

describe("arrondi au plus proche, moitié vers le haut en valeur absolue", () => {
  it("cas usuels et négatifs", () => {
    expect(mulDivRound(900, 1_333, 1_000)).toBe(1_200);
    expect(mulDivRound(1_000, 1_500, 1_000)).toBe(1_500);
    expect(mulDivRound(5, 1, 2)).toBe(3);
    expect(mulDivRound(-5, 1, 2)).toBe(-3);
    expect(mulDivRound(1_234, 10_000, 10_000)).toBe(1_234);
    expect(mulDivRound(1, 2, 0)).toBe(0);
  });
});
