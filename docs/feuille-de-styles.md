# Feuille de styles partagée TIMBAK (`packages/shared/styles/timbak.css`)

Ce document reprend la feuille de styles officielle de **TIMBAK** (Tailwind CSS v4) telle qu'elle est depuis T4.4 (16/12/2026, ADR-050) : surfaces charbon, filets de 1 px, police Inter embarquée, jetons de la barre latérale et des en-têtes fixes, anciens noms redirigés vers les nouvelles valeurs, **Mode Terrain gardé à l'identique** (`.terrain-theme`) et accessibilité (`prefers-reduced-motion`). L'effet « comète » est retiré.

**Le fichier `packages/shared/styles/timbak.css` fait foi** ; copie ci-dessous à la date de la mise à jour.

Repères pour les écrans :
- Nouveaux noms : `bg-app`, `bg-surface`, `bg-elevated`, `bg-accent`, `hover:bg-accent-strong`, `text-accent-text`, `border-line`, `border-line-subtle`, `text-primary`, `text-secondary`, `text-muted`.
- Anciens noms toujours valables (redirigés) : `bg-chrome-*`, `text-text-*`, `text-status-*`, `accent-primary`, `var(--border-card)`, `--radius-inner`, `--radius-card`.
- Mesures : `--sidebar-width` 252 px, `--header-height` 64 px, `--radius-sm` 8 px, `--radius-md` 12 px, `--radius-lg` 14 px.
- Gabarit des fiches et listes : composant `Page` (`packages/ui/src/components/Page.tsx`) ; lecteur vocal : `VoicePlayer`.

~~~css
/* Feuille de styles officielle TIMBAK — source : docs/feuille-de-styles.md (T4.4, ADR-050) */
@import "tailwindcss";

/* Police Inter embarquée (licence OFL, fonts/LICENSE.txt) : rien n'est chargé depuis Internet. */
@font-face {
  font-family: "Inter";
  src: url("./fonts/InterVariable.woff2") format("woff2");
  font-weight: 100 900;
  font-style: normal;
  font-display: swap;
}

/*
 * Couleurs de l'application (T4.4). Les écrans les lisent par les classes Tailwind ci-dessous ; les anciens noms
 * (chrome-*, text-body…) pointent vers les nouvelles valeurs. Le Mode Terrain les remet à l'identique (.terrain-theme).
 */
:root {
  color-scheme: dark;

  --bg-app: #0E0F11;
  --bg-sidebar: #121316;
  --bg-surface: #16181C;
  --bg-elevated: #1D2026;
  --bg-input: #111316;
  --bg-hover: #23262D;

  --border-subtle: rgba(255, 255, 255, 0.07);
  --border-default: rgba(255, 255, 255, 0.11);
  --border-hover: rgba(255, 255, 255, 0.18);
  --border-focus: rgba(168, 199, 250, 0.55);
  --surface-highlight: inset 0 1px 0 rgba(255, 255, 255, 0.045);

  --text-primary: #F4F5F7;
  --text-body: #E3E3E3;
  --text-secondary: #A1A7B3;
  --text-muted: #868D9B;

  --accent: #A8C7FA;
  --accent-hover: #C2D8FC;
  --accent-text: #0B1220;
  --accent-soft: rgba(168, 199, 250, 0.12);

  --ok-text: #6EE7B7;
  --ok-bg: rgba(16, 185, 129, 0.12);
  --ok-border: rgba(16, 185, 129, 0.28);

  --warn-text: #FCD34D;
  --warn-bg: rgba(245, 158, 11, 0.12);
  --warn-border: rgba(245, 158, 11, 0.28);

  --danger-text: #FCA5A5;
  --danger-bg: rgba(239, 68, 68, 0.12);
  --danger-border: rgba(239, 68, 68, 0.28);

  --radius-sm: 8px;
  --radius-md: 12px;
  --radius-lg: 14px;
  --radius-pill: 9999px;
  --sidebar-width: 252px;
  --header-height: 64px;
  --transition-fast: 150ms cubic-bezier(0.2, 0.8, 0.2, 1);

  /* Anciens noms gardés (écrits tels quels dans les écrans) : bordures et rayons. */
  --border-card: rgba(255, 255, 255, 0.11);
  --border-strong: rgba(255, 255, 255, 0.11);
  --radius-inner: 12px;
  --radius-card: 14px;
}

@theme {
  --font-sans: "Inter", system-ui, -apple-system, sans-serif;
}

@theme inline {
  /* Nouveaux noms */
  --color-app: var(--bg-app);
  --color-sidebar: var(--bg-sidebar);
  --color-surface: var(--bg-surface);
  --color-elevated: var(--bg-elevated);
  --color-input: var(--bg-input);
  --color-hover: var(--bg-hover);
  --color-primary: var(--text-primary);
  --color-secondary: var(--text-secondary);
  --color-muted: var(--text-muted);
  --color-accent: var(--accent);
  --color-accent-strong: var(--accent-hover);
  --color-accent-text: var(--accent-text);
  --color-accent-soft: var(--accent-soft);
  --color-ok: var(--ok-text);
  --color-ok-bg: var(--ok-bg);
  --color-ok-border: var(--ok-border);
  --color-warn: var(--warn-text);
  --color-warn-bg: var(--warn-bg);
  --color-warn-border: var(--warn-border);
  --color-danger: var(--danger-text);
  --color-danger-bg: var(--danger-bg);
  --color-danger-border: var(--danger-border);
  --color-line-subtle: var(--border-subtle);
  --color-line: var(--border-default);
  --color-line-hover: var(--border-hover);
  --color-line-focus: var(--border-focus);

  /* Anciens noms, redirigés */
  --color-chrome-bg: var(--bg-app);
  --color-chrome-panel: var(--bg-sidebar);
  --color-chrome-surface: var(--bg-surface);
  --color-chrome-elevated: var(--bg-elevated);
  --color-chrome-hover: var(--bg-hover);
  --color-text-primary: var(--text-primary);
  --color-text-body: var(--text-body);
  --color-text-secondary: var(--text-secondary);
  --color-text-muted: var(--text-muted);
  --color-accent-primary: var(--accent);
  --color-accent-hover: var(--accent-hover);
  --color-accent-on-primary: var(--accent-text);
  --color-status-success: var(--ok-text);
  --color-status-pending: var(--warn-text);
  --color-status-warning: var(--danger-text);

  /* Rayons */
  --radius-card: var(--radius-lg);
  --radius-modal: var(--radius-lg);
  --radius-prompt: var(--radius-md);
  --radius-inner: var(--radius-md);
}

/*
 * Mode Terrain (ADR-038) : couleurs, police et chiffres d'avant T4.4, à l'identique ; seule la police Inter, désormais
 * embarquée, s'applique aussi (accord de Nicolas, 16/12). Contraste ≥ 7:1.
 */
.terrain-theme {
  --bg-app: #131314;
  --bg-sidebar: #18191A;
  --bg-surface: #1E1F20;
  --bg-elevated: #282A2C;
  --bg-hover: #333537;
  --text-primary: #FFFFFF;
  --text-body: #E3E3E3;
  --text-secondary: #E3E3E3;
  --text-muted: #9AA0A6;
  --accent: #A8C7FA;
  --accent-hover: #D3E3FD;
  --accent-text: #041E49;
  --ok-text: #81C995;
  --warn-text: #FDD663;
  --danger-text: #F28B82;
  --border-card: rgba(255, 255, 255, 0.08);
  --border-strong: rgba(255, 255, 255, 0.10);
  --radius-inner: 16px;
  --radius-card: 28px;
  font-variant-numeric: normal;
}

body {
  background-color: var(--bg-app);
  color: var(--text-body);
  font-family: var(--font-sans);
  font-size: 16px;
  -webkit-font-smoothing: antialiased;
  overflow-x: hidden;
  /* Chiffres alignés partout (montants, quantités, taux, dates, numéros) ; le Mode Terrain garde les siens. */
  font-variant-numeric: tabular-nums;
}

body:has(.terrain-theme) {
  background-color: #131314;
}

/* Chiffres alignés obligatoires sur tous les montants */
.amount {
  font-variant-numeric: tabular-nums;
}

/* Mouvement coupé quand l'appareil le demande. */
@media (prefers-reduced-motion: reduce) {
  *,
  *::before,
  *::after {
    transition: none !important;
    animation: none !important;
    scroll-behavior: auto !important;
  }
}

/* Barre de défilement sobre */
::-webkit-scrollbar {
  width: 8px;
  height: 8px;
}
::-webkit-scrollbar-track {
  background: var(--bg-app);
}
::-webkit-scrollbar-thumb {
  background: var(--bg-hover);
  border-radius: 999px;
}
::-webkit-scrollbar-thumb:hover {
  background: #3A3E47;
}
/* Mode Terrain : la barre de défilement de la page garde ses couleurs d'avant. */
:root:has(.terrain-theme)::-webkit-scrollbar-track {
  background: #131314;
}
:root:has(.terrain-theme)::-webkit-scrollbar-thumb {
  background: #333537;
}
:root:has(.terrain-theme)::-webkit-scrollbar-thumb:hover {
  background: #4A4D50;
}
~~~
