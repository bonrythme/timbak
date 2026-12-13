import { describe, expect, it } from "vitest";
import { stampSvg } from "./stamp.js";

const base = { legalName: "PLOMBERIE DU LAGON", addressLine1: "12 RUE DES LILAS", addressLine2: null, postalCode: "97400", city: "SAINT-DENIS", siret: "99900000100019" };

describe("stampSvg", () => {
  it("contient l'identité de l'entreprise", () => {
    const s = stampSvg(base);
    expect(s.startsWith("<svg")).toBe(true);
    expect(s).toContain("PLOMBERIE DU LAGON");
    expect(s).toContain("12 RUE DES LILAS");
    expect(s).toContain("97400 SAINT-DENIS");
    expect(s).toContain("SIRET 999 000 001 00019");
  });
  it("échappe tout texte (aucune injection possible)", () => {
    const s = stampSvg({ ...base, legalName: `<script>alert(1)</script> & "Fils" l'aîné`, city: "<img>" });
    expect(s).toContain("&lt;script&gt;");
    expect(s).toContain("&amp;");
    expect(s).toContain("&quot;Fils&quot;");
    expect(s).toContain("&apos;");
    expect(s).not.toContain("<script");
    expect(s).not.toContain("<img");
    expect(s).not.toMatch(/href|on\w+=/i);
  });
  it("raison sociale très longue : 2 lignes au plus, terminée par …", () => {
    const s = stampSvg({ ...base, legalName: "A".repeat(50) + " " + "B".repeat(150) });
    const lines = [...s.matchAll(/<text[^>]*font-weight="700"[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]!);
    expect(lines.length).toBeLessThanOrEqual(2);
    expect(lines.every((l) => l.length <= 32)).toBe(true);
    expect(lines.at(-1)!.endsWith("…")).toBe(true);
  });
  it("sans SIRET : pas de ligne SIRET ; complément d'adresse affiché", () => {
    const s = stampSvg({ ...base, siret: null, addressLine2: "BAT B" });
    expect(s).not.toContain("SIRET");
    expect(s).toContain("BAT B");
  });

  it("caractères de contrôle retirés : le tampon reste une image valide", () => {
    const s = stampSvg({ ...base, addressLine2: "x\u0001y", city: "SAINT\u0000DENIS" });
    expect(s).not.toMatch(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/);
    expect(s).toContain("x y");
  });
  it("une ligne trop large est resserrée pour rester dans le cadre", () => {
    const s = stampSvg({ ...base, legalName: "W".repeat(32), addressLine1: "M".repeat(44) });
    const long = [...s.matchAll(/<text([^>]*)>([^<]*)<\/text>/g)].filter((m) => m[2] === "W".repeat(32) || m[2] === "M".repeat(44));
    expect(long).toHaveLength(2);
    for (const m of long) expect(m[1]).toMatch(/textLength="330" lengthAdjust="spacingAndGlyphs"/);
    expect(stampSvg(base)).not.toContain("textLength");
  });
});
