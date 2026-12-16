import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ICON_NAMES, Icon } from "./icons.js";

describe("icônes d'interface (T4.4)", () => {
  it("chaque icône est un trait à la couleur du texte, décoratif, sans couleur propre", () => {
    expect(ICON_NAMES.length).toBe(25);
    for (const name of ICON_NAMES) {
      const html = renderToStaticMarkup(createElement(Icon, { name }));
      expect(html, name).toMatch(/^<svg[^>]*aria-hidden="true"/);
      expect(html, name).toContain('stroke="currentColor"');
      expect(html, name).toMatch(/<(path|rect|circle|line|polyline|polygon|ellipse) /);
      expect(html, name).not.toMatch(/#[0-9a-f]{3,6}|fill="(?!none)/i);
    }
  });
});
