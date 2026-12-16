import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DEMANDE_PAGE_HTML, demandeInfoLine } from "./page.js";

/* T4.1 étape 2 (ADR-045) : la page du lien de demande n'interprète jamais de HTML (même règle que /depot). */
const js = readFileSync(new URL("./assets/demande.js", import.meta.url), "utf8");

describe("page du lien de demande : aucun HTML interprété", () => {
  it("demande.js n'utilise ni innerHTML, ni outerHTML, ni insertAdjacentHTML, ni document.write, ni eval, ni Function", () => {
    for (const bad of ["innerHTML", "outerHTML", "insertAdjacentHTML", "document.write", "eval(", "new Function", "setTimeout(\"", "setInterval(\""]) expect(js).not.toContain(bad);
    expect(js).toContain("textContent");
    expect(js).toContain('"x-demande-token"');
  });
  it("HTML fixe : aucun style= ni on…=, aucun script en ligne, aucune ressource externe", () => {
    expect(DEMANDE_PAGE_HTML).not.toMatch(/\sstyle\s*=/i);
    expect(DEMANDE_PAGE_HTML).not.toMatch(/\son[a-z]+\s*=/i);
    expect(DEMANDE_PAGE_HTML).not.toMatch(/<script(?![^>]*\ssrc="\/demande\/assets\/demande\.js")/i);
    expect(DEMANDE_PAGE_HTML).not.toMatch(/(src|href)="(https?:)?\/\//i);
    expect(DEMANDE_PAGE_HTML).toContain('<meta name="robots" content="noindex, nofollow">');
  });
  it("ligne d'information : texte exact validé par Nicolas", () => {
    expect(demandeInfoLine("Plomberie Martin")).toBe(
      "Vos coordonnées sont transmises à Plomberie Martin pour répondre à votre demande ; vos précisions peuvent être lues par un outil automatique hébergé en Europe et sont gardées 12 mois au plus sans suite.",
    );
  });
});
