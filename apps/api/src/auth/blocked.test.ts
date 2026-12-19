import { describe, expect, it } from "vitest";
import { createBlockList } from "./blocked.js";

describe("liste des accès suspendus", () => {
  it("compare sans tenir compte des majuscules ni des espaces", () => {
    const list = createBlockList([" Paul@Exemple.FR "]);
    expect(list.empty).toBe(false);
    expect(list.has("paul@exemple.fr")).toBe(true);
    expect(list.has("  PAUL@exemple.fr")).toBe(true);
    expect(list.has("autre@exemple.fr")).toBe(false);
  });

  it("vide : personne n'est suspendu, ni un salarié sans email", () => {
    const list = createBlockList([]);
    expect(list.empty).toBe(true);
    expect(list.has("paul@exemple.fr")).toBe(false);
    expect(createBlockList(["a@b.fr"]).has(null)).toBe(false);
  });
});
