import { defineConfig } from "@playwright/test";
import base from "./playwright.config.js";

/**
 * T4.3 1c (ADR-049) : l'application construite, servie avec la même règle de sécurité (CSP) que dans Tauri.
 * `pnpm test:e2e:csp` (aussi lancé par `pnpm test:e2e`). Chromium ici ; WebKit (Mac) sur une vraie machine
 * (docs/pilotes-checklist.md).
 */
type WebServer = Exclude<NonNullable<typeof base.webServer>, unknown[]>;
const api = (base.webServer as WebServer[])[0]!;
export default defineConfig({
  ...base,
  // Parcours qui touchent à ce que la règle pourrait bloquer : PDF et son lecteur, lecteur vocal et photos (`blob:`),
  // export comptable, facture reçue (cadre), palette Ctrl+K, fiches en 2 colonnes.
  testMatch: ["csp.spec.ts", "documents.spec.ts", "missions.spec.ts", "classeur.spec.ts", "factures-recues.spec.ts", "shell.spec.ts", "fiches.spec.ts", "devis-envoi.spec.ts"],
  testIgnore: [],
  use: { ...base.use, baseURL: "http://localhost:1421" },
  webServer: [
    api,
    {
      command: "vite build && vite preview",
      url: "http://localhost:1421",
      reuseExistingServer: false,
      timeout: 180_000,
      env: { TIMBAK_CSP_PREVIEW: "1" },
    },
  ],
});
