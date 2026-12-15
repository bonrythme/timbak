import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DEPOT_PAGE_HTML } from "./page.js";

/* T3.3 étape 2 (garde-fous de Nicolas du 15/12 16:30) — la page de dépôt n'interprète jamais de HTML. */
const js = readFileSync(new URL("./assets/depot.js", import.meta.url), "utf8");

describe("page de dépôt : aucun HTML interprété", () => {
  it("depot.js n'utilise ni innerHTML, ni outerHTML, ni insertAdjacentHTML, ni document.write, ni eval, ni Function", () => {
    for (const bad of ["innerHTML", "outerHTML", "insertAdjacentHTML", "document.write", "eval(", "new Function", "setTimeout(\"", "setInterval(\""]) expect(js).not.toContain(bad);
    expect(js).toContain("textContent");
  });
  it("HTML fixe : aucun attribut style= ni on…=, aucun script en ligne, aucune ressource externe", () => {
    expect(DEPOT_PAGE_HTML).not.toMatch(/\sstyle\s*=/i);
    expect(DEPOT_PAGE_HTML).not.toMatch(/\son[a-z]+\s*=/i);
    expect(DEPOT_PAGE_HTML).not.toMatch(/<script(?![^>]*\ssrc="\/depot\/assets\/depot\.js")/i);
    expect(DEPOT_PAGE_HTML).not.toMatch(/(src|href)="(https?:)?\/\//i);
    expect(DEPOT_PAGE_HTML).toContain('<meta name="robots" content="noindex, nofollow">');
  });
});
