import { describe, expect, it } from "vitest";
import logoSvg from "../assets/timbak-logo.svg?raw";
import markSvg from "../assets/timbak-mark.svg?raw";

const read = (name: string) => (name === "timbak-logo.svg" ? logoSvg : markSvg);

describe("logo officiel (T4.4)", () => {
  for (const name of ["timbak-logo.svg", "timbak-mark.svg"]) {
    it(`${name} : une seule couleur, currentColor, sans taille figée`, () => {
      const svg = read(name);
      const open = /<svg[^>]*>/.exec(svg)?.[0] ?? "";
      expect(open).not.toMatch(/\s(width|height)=/);
      expect(open).toContain('aria-label="Timbak"');
      expect([...svg.matchAll(/fill="([^"]+)"/g)].map((m) => m[1])).toEqual(["currentColor"]);
      expect(svg).not.toMatch(/#[0-9a-f]{3,6}\b|gradient/i);
    });
  }

  it("le monogramme est dans un carré", () => {
    const [, , w, h] = (/viewBox="([^"]+)"/.exec(read("timbak-mark.svg"))?.[1] ?? "").split(" ").map(Number);
    expect(w).toBeGreaterThan(0);
    expect(w).toBe(h);
  });

  it("le monogramme est la partie gauche du logo (4 formes)", () => {
    const d = (s: string) => /\sd="([^"]+)"/.exec(s)?.[1] ?? "";
    const mark = d(read("timbak-mark.svg"));
    expect(mark.split(/(?=M)/).filter((p) => p.trim()).length).toBe(4);
    for (const part of mark.split(/(?=M)/).filter((p) => p.trim())) expect(d(read("timbak-logo.svg"))).toContain(part.trim());
  });
});
