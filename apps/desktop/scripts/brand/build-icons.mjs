// T4.4 — Icônes d'application tirées du monogramme : blanc #F4F5F7 sur charbon #0E0F11, ≈ 22 % de marge.
// Usage (depuis la racine) : node apps/desktop/scripts/brand/build-icons.mjs
// puis : pnpm --filter @timbak/desktop tauri icon src-tauri/app-icon.png
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { chromium } from "@playwright/test";

const BG = "#0E0F11";
const FG = "#F4F5F7";
const mark = readFileSync("packages/ui/src/assets/timbak-mark.svg", "utf8").replace(/ role="img" aria-label="Timbak"/, "");

/** Monogramme centré dans un carré `side`, occupant `ratio` du côté ; fond plein ou transparent. */
function page(side, ratio, background) {
  const s = Math.round(side * ratio);
  return `<html><body style="margin:0;width:${side}px;height:${side}px;display:grid;place-items:center;background:${background};color:${FG}">${mark.replace("<svg ", `<svg width="${s}" height="${s}" `)}</body></html>`;
}

const exe = process.env.PLAYWRIGHT_CHROMIUM_PATH;
const browser = await chromium.launch(exe ? { executablePath: exe } : {});
async function shoot(path, side, ratio, background) {
  const p = await browser.newPage({ viewport: { width: side, height: side } });
  await p.setContent(page(side, ratio, background));
  await p.screenshot({ path, omitBackground: background === "transparent" });
  await p.close();
}

mkdirSync("apps/mobile/resources", { recursive: true });
// 56 % du côté = 22 % de marge de chaque côté.
await shoot("apps/desktop/src-tauri/app-icon.png", 1024, 0.56, BG);
await shoot("apps/mobile/resources/icon.png", 1024, 0.56, BG);
// Android adaptatif : avant-plan dans la zone sûre (66 % du calque), donc symbole à 0,56 × 0,66 ≈ 37 %.
await shoot("apps/mobile/resources/icon-foreground.png", 1024, 0.37, "transparent");
await shoot("apps/mobile/resources/icon-background.png", 1024, 0, BG);
await shoot("apps/mobile/resources/splash.png", 2732, 0.18, BG);
await browser.close();

// Favicon : même dessin, carré arrondi.
const inner = mark.replace(/<svg[^>]*>/, "").replace("</svg>", "").replace('fill="currentColor"', `fill="${FG}"`);
const vb = /viewBox="([^"]+)"/.exec(mark)[1].split(" ").map(Number);
const side = vb[2] / 0.56;
const off = (side - vb[2]) / 2;
const favicon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${side.toFixed(1)} ${side.toFixed(1)}"><rect width="100%" height="100%" rx="${(side * 0.2).toFixed(1)}" fill="${BG}"/><g transform="translate(${(off - vb[0]).toFixed(1)} ${(off - vb[1]).toFixed(1)})">${inner}</g></svg>\n`;
for (const app of ["desktop", "mobile"]) {
  mkdirSync(`apps/${app}/public`, { recursive: true });
  writeFileSync(`apps/${app}/public/favicon.svg`, favicon);
}
console.log("icônes écrites");
