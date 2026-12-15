// @ts-check
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { pdfjsFiles } from "./pdfjs-assets.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

describe("affichage des pages (pdf.js)", () => {
  const require = createRequire(import.meta.url);
  const root = path.dirname(require.resolve("pdfjs-dist/package.json"));

  it("version exacte épinglée, acceptée par Nicolas le 15/12", () => {
    const own = JSON.parse(readFileSync(path.join(__dirname, "../package.json"), "utf8"));
    expect(own.dependencies["pdfjs-dist"]).toBe("6.5.438");
    expect(JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).version).toBe("6.5.438");
  });

  it("aucun code du PDF exécuté : la bibliothèque n'a plus aucun chemin eval / new Function", () => {
    for (const f of ["build/pdf.mjs", "build/pdf.worker.min.mjs"]) {
      const src = readFileSync(path.join(root, f), "utf8");
      expect(src).not.toMatch(/[^\w.$]eval\(/);
      expect(src).not.toMatch(/new Function\(/);
    }
  });

  it("données empaquetées : polices, encodages, décodeurs d'images ; jamais le décodeur de scripts", () => {
    const keys = [...pdfjsFiles().keys()];
    expect(keys.some((/** @type {string} */ k) => k.startsWith("standard_fonts/"))).toBe(true);
    expect(keys.some((/** @type {string} */ k) => k.startsWith("cmaps/"))).toBe(true);
    expect(keys).toContain("wasm/openjpeg.wasm");
    expect(keys.some((/** @type {string} */ k) => /quickjs/i.test(k))).toBe(false);
  });
});
