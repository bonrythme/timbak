# Feuille de styles partagée TIMBAK (`packages/shared/styles/timbak.css`)

Ce document contient la feuille de styles officielle de **TIMBAK** (compatible Tailwind CSS v4), incluant les tokens Dark Mode Chrome / Material You, le token d'état Ambre (`#FDD663`), l'effet Comète au clic (`360°`) et la gestion de l'accessibilité (`prefers-reduced-motion`).

~~~css
@import "tailwindcss";

@theme {
  /* Typographie */
  --font-sans: "Inter", system-ui, -apple-system, sans-serif;

  /* Surfaces Chrome Dark */
  --color-chrome-bg: #131314;
  --color-chrome-panel: #18191A;
  --color-chrome-surface: #1E1F20;
  --color-chrome-elevated: #282A2C;
  --color-chrome-hover: #333537;

  /* Textes */
  --color-text-primary: #FFFFFF;
  --color-text-body: #E3E3E3;
  --color-text-muted: #9AA0A6;

  /* Accents & Sémantique */
  --color-accent-primary: #A8C7FA;
  --color-accent-hover: #D3E3FD;
  --color-accent-on-primary: #041E49;
  --color-status-success: #81C995;
  --color-status-pending: #FDD663;
  --color-status-warning: #F28B82;
  --color-status-purple: #C58AF9;

  /* Rayons Material You */
  --radius-card: 28px;
  --radius-modal: 28px;
  --radius-prompt: 22px;
  --radius-inner: 16px;
}

:root {
  color-scheme: dark;
  --border-subtle: rgba(255, 255, 255, 0.06);
  --border-card: rgba(255, 255, 255, 0.08);
  --border-strong: rgba(255, 255, 255, 0.10);
}

body {
  background-color: var(--color-chrome-bg);
  color: var(--color-text-body);
  font-family: var(--font-sans);
  font-size: 16px;
  -webkit-font-smoothing: antialiased;
  overflow-x: hidden;
}

/* Chiffres alignés obligatoires sur tous les montants */
.amount {
  font-variant-numeric: tabular-nums;
}

/* =========================================================
   EFFET COMÈTE — GOOGLE CHROME MODE IA
   Déclenchement unique au clic : 1 tour (360°) puis fondu.
   Zéro effet permanent au repos.
========================================================= */
@property --ai-angle {
  syntax: "<angle>";
  initial-value: 0deg;
  inherits: true;
}

@keyframes aiBorderSpin {
  0% {
    --ai-angle: 0deg;
  }
  100% {
    --ai-angle: 360deg;
  }
}

@keyframes aiBorderFadeOnce {
  0% { opacity: 0; }
  10% { opacity: 1; }
  82% { opacity: 1; }
  100% { opacity: 0; }
}

@keyframes aiHaloFadeOnce {
  0% { opacity: 0; }
  12% { opacity: 0.65; }
  78% { opacity: 0.5; }
  100% { opacity: 0; }
}

.chrome-ai-glow {
  position: relative;
  z-index: 2;
  isolation: isolate;
}

.chrome-ai-glow::before {
  content: "";
  position: absolute;
  inset: -2px;
  border-radius: inherit;
  padding: 2px;
  --ai-angle: 0deg;
  background: conic-gradient(
    from var(--ai-angle),
    transparent 0%,
    transparent 46%,
    rgba(217, 101, 112, 0) 48%,
    #D96570 60%,
    #9B72CB 74%,
    #4285F4 86%,
    #D3E3FD 94%,
    transparent 100%
  );
  -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
  -webkit-mask-composite: xor;
  mask-composite: exclude;
  pointer-events: none;
  z-index: 2;
  animation:
    aiBorderSpin 1.05s cubic-bezier(0.35, 0, 0.25, 1) 1 forwards,
    aiBorderFadeOnce 1.05s ease-out 1 forwards;
}

.chrome-ai-glow::after {
  content: "";
  position: absolute;
  inset: -2px;
  border-radius: inherit;
  --ai-angle: 0deg;
  background: conic-gradient(
    from var(--ai-angle),
    transparent 0%,
    transparent 52%,
    rgba(217, 101, 112, 0.35) 64%,
    rgba(155, 114, 203, 0.45) 76%,
    rgba(66, 133, 244, 0.55) 88%,
    rgba(211, 227, 253, 0.65) 94%,
    transparent 100%
  );
  filter: blur(2.5px);
  opacity: 0;
  pointer-events: none;
  z-index: -1;
  animation:
    aiBorderSpin 1.05s cubic-bezier(0.35, 0, 0.25, 1) 1 forwards,
    aiHaloFadeOnce 1.05s ease-out 1 forwards;
}

.chrome-ai-executing::after {
  filter: blur(3.5px);
}

/* Accessibilité : désactivation de la rotation si l'utilisateur préfère moins d'animations */
@media (prefers-reduced-motion: reduce) {
  .chrome-ai-glow::before,
  .chrome-ai-glow::after {
    animation: none;
    opacity: 0;
  }
}

/* Scrollbar Chrome Dark */
::-webkit-scrollbar {
  width: 8px;
  height: 8px;
}
::-webkit-scrollbar-track {
  background: #131314;
}
::-webkit-scrollbar-thumb {
  background: #333537;
  border-radius: 999px;
}
::-webkit-scrollbar-thumb:hover {
  background: #4A4D50;
}
~~~