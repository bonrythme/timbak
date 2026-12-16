// T4.4 — Tire du logo officiel (horizontal-blanc.svg) le logo en currentColor et le monogramme seul en carré.
// Usage : node apps/desktop/scripts/brand/extract-logo.mjs <horizontal-blanc.svg> <dossier de sortie>
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "@playwright/test";

const [source, outDir] = process.argv.slice(2);
if (!source || !outDir) throw new Error("usage : extract-logo.mjs <source.svg> <dossier>");
const svg = readFileSync(source, "utf8");
const d = /\sd="([^"]+)"/.exec(svg)?.[1];
if (!d) throw new Error("tracé introuvable");
// Sous-tracés : chaque « M » ouvre une forme. Le monogramme est à gauche du mot (x < 900).
const parts = d.split(/(?=M)/).map((s) => s.trim()).filter(Boolean);
const xs = (p) => [...p.matchAll(/(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/g)].map((m) => Number(m[1]));
const mark = parts.filter((p) => Math.max(...xs(p)) < 900);
if (mark.length !== 4) throw new Error(`monogramme : 4 formes attendues, ${mark.length} trouvées`);
const markD = mark.join("");

// Navigateur de Playwright, ou celui indiqué par PLAYWRIGHT_CHROMIUM_PATH (comme les tests e2e).
const exe = process.env.PLAYWRIGHT_CHROMIUM_PATH;
const browser = await chromium.launch(exe ? { executablePath: exe } : {});
const page = await browser.newPage();
const bbox = async (path) => {
  await page.setContent(`<svg xmlns="http://www.w3.org/2000/svg"><path d="${path}"/></svg>`);
  return page.evaluate(() => {
    const b = document.querySelector("path").getBBox();
    return { x: b.x, y: b.y, w: b.width, h: b.height };
  });
};
const all = await bbox(d);
const m = await bbox(markD);
await browser.close();

const r = (n) => Math.round(n * 10) / 10;
writeFileSync(
  join(outDir, "timbak-logo.svg"),
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${r(all.x)} ${r(all.y)} ${r(all.w)} ${r(all.h)}" role="img" aria-label="Timbak"><path fill="currentColor" fill-rule="evenodd" d="${d}"/></svg>\n`,
);
// Carré centré, sans marge : la marge se pose là où le monogramme est utilisé (icônes : 22 %).
const side = Math.max(m.w, m.h);
const x0 = m.x - (side - m.w) / 2;
const y0 = m.y - (side - m.h) / 2;
writeFileSync(
  join(outDir, "timbak-mark.svg"),
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${r(x0)} ${r(y0)} ${r(side)} ${r(side)}" role="img" aria-label="Timbak"><path fill="currentColor" fill-rule="evenodd" d="${markD}"/></svg>\n`,
);
console.log("logo", all, "monogramme", m);
