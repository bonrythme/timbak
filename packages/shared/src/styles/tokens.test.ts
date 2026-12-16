import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { blend, contrastRatio, parseRgba } from "./contrast.js";

/** T4.4 (ADR-050) : couleurs de la feuille de styles officielle, contrastes et Mode Terrain figé. */
const css = readFileSync(new URL("../../styles/timbak.css", import.meta.url), "utf8");

/** Déclarations d'un bloc dont le sélecteur est donné exactement (premier trouvé). */
function block(selector: string): Record<string, string> {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`bloc ${selector} absent`);
  const body = css.slice(css.indexOf("{", start) + 1, css.indexOf("\n}", start));
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out[m[1]!] = m[2]!.trim();
  return out;
}

const root = block(":root");
const terrain = block(".terrain-theme");

const EXPECTED: Record<string, string> = {
  "--bg-app": "#0E0F11",
  "--bg-sidebar": "#121316",
  "--bg-surface": "#16181C",
  "--bg-elevated": "#1D2026",
  "--bg-input": "#111316",
  "--border-subtle": "rgba(255, 255, 255, 0.07)",
  "--border-default": "rgba(255, 255, 255, 0.11)",
  "--border-hover": "rgba(255, 255, 255, 0.18)",
  "--border-focus": "rgba(168, 199, 250, 0.55)",
  "--surface-highlight": "inset 0 1px 0 rgba(255, 255, 255, 0.045)",
  "--text-primary": "#F4F5F7",
  "--text-secondary": "#A1A7B3",
  "--text-muted": "#868D9B",
  "--accent": "#A8C7FA",
  "--accent-hover": "#C2D8FC",
  "--accent-text": "#0B1220",
  "--accent-soft": "rgba(168, 199, 250, 0.12)",
  "--ok-text": "#6EE7B7",
  "--ok-bg": "rgba(16, 185, 129, 0.12)",
  "--ok-border": "rgba(16, 185, 129, 0.28)",
  "--warn-text": "#FCD34D",
  "--warn-bg": "rgba(245, 158, 11, 0.12)",
  "--warn-border": "rgba(245, 158, 11, 0.28)",
  "--danger-text": "#FCA5A5",
  "--danger-bg": "rgba(239, 68, 68, 0.12)",
  "--danger-border": "rgba(239, 68, 68, 0.28)",
  "--radius-sm": "8px",
  "--radius-md": "12px",
  "--radius-lg": "14px",
  "--radius-pill": "9999px",
  "--sidebar-width": "252px",
  "--header-height": "64px",
  "--transition-fast": "150ms cubic-bezier(0.2, 0.8, 0.2, 1)",
};

const BACKGROUNDS = ["--bg-app", "--bg-sidebar", "--bg-surface", "--bg-elevated", "--bg-input", "--bg-hover"];
const TEXTS = ["--text-primary", "--text-body", "--text-secondary", "--text-muted", "--accent", "--ok-text", "--warn-text", "--danger-text"];

describe("couleurs officielles (T4.4)", () => {
  it("chaque couleur demandée a sa valeur exacte", () => {
    for (const [name, value] of Object.entries(EXPECTED)) expect(root[name], name).toBe(value);
  });

  it("tous les textes font au moins 4,5:1 sur tous les fonds", () => {
    for (const t of TEXTS) for (const b of BACKGROUNDS) expect(contrastRatio(root[t]!, root[b]!), `${t} sur ${b}`).toBeGreaterThanOrEqual(4.5);
  });

  it("sur un fond teinté, le texte secondaire et le texte de l'état restent à 4,5:1 ; le texte discret n'y suffit pas", () => {
    const tints: [string, string][] = [["--ok-bg", "--ok-text"], ["--warn-bg", "--warn-text"], ["--danger-bg", "--danger-text"], ["--accent-soft", "--accent"]];
    for (const [tint, text] of tints)
      for (const base of ["--bg-surface", "--bg-elevated"]) {
        const { hex, alpha } = parseRgba(root[tint]!);
        const bg = blend(hex, alpha, root[base]!);
        for (const t of ["--text-primary", "--text-secondary", text]) expect(contrastRatio(root[t]!, bg), `${t} sur ${tint}/${base}`).toBeGreaterThanOrEqual(4.5);
      }
    // Règle de la conception : jamais --text-muted sur fond teinté (3,75 à 4,47:1).
    const { hex, alpha } = parseRgba(root["--accent-soft"]!);
    expect(contrastRatio(root["--text-muted"]!, blend(hex, alpha, root["--bg-elevated"]!))).toBeLessThan(4.5);
  });

  it("le texte du bouton principal fait au moins 4,5:1 au repos et au survol", () => {
    expect(contrastRatio(root["--accent-text"]!, root["--accent"]!)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(root["--accent-text"]!, root["--accent-hover"]!)).toBeGreaterThanOrEqual(4.5);
  });

  it("le Mode Terrain garde exactement ses couleurs d'avant, à 7:1 au moins", () => {
    expect(terrain).toMatchObject({
      "--bg-app": "#131314",
      "--bg-surface": "#1E1F20",
      "--text-primary": "#FFFFFF",
      "--text-body": "#E3E3E3",
      "--accent": "#A8C7FA",
      "--ok-text": "#81C995",
      "--warn-text": "#FDD663",
    });
    for (const t of ["--text-primary", "--text-body"]) for (const b of ["--bg-app", "--bg-surface"]) expect(contrastRatio(terrain[t]!, terrain[b]!)).toBeGreaterThanOrEqual(7);
  });

  it("en Mode Terrain, la barre de défilement de la page garde ses couleurs d'avant", () => {
    const rule = (sel: string) => css.slice(css.indexOf(`${sel} {`), css.indexOf("}", css.indexOf(`${sel} {`)));
    expect(rule(":root:has(.terrain-theme)::-webkit-scrollbar-track")).toContain("#131314");
    expect(rule(":root:has(.terrain-theme)::-webkit-scrollbar-thumb")).toContain("#333537");
    expect(rule(":root:has(.terrain-theme)::-webkit-scrollbar-thumb:hover")).toContain("#4A4D50");
  });

  it("plus de comète violette ni de dégradé néon", () => {
    expect(css).not.toMatch(/chrome-ai-glow|#D96570|#9B72CB|conic-gradient/i);
  });

  it("la police est locale (aucune adresse Internet)", () => {
    expect(css).toMatch(/@font-face[\s\S]*url\("\.\/fonts\/InterVariable\.woff2"\)/);
    expect(css).not.toMatch(/https?:\/\//);
  });

  it("le mouvement est coupé quand l'appareil le demande", () => {
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*transition: none/);
  });

  it("chaque variable utilisée par les écrans est définie", () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const f of readdirSync(dir)) {
        const p = join(dir, f);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.tsx?$/.test(f)) files.push(p);
      }
    };
    walk(new URL("../../../ui/src", import.meta.url).pathname);
    const used = new Set(files.flatMap((f) => [...readFileSync(f, "utf8").matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]!)));
    expect(used.size).toBeGreaterThan(0);
    for (const v of used) expect(css, v).toMatch(new RegExp(`${v}\\s*:`));
  });
});
