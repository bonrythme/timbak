import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { pdfjsAssets } from "@timbak/ui/vite-pdfjs";
import { defineConfig } from "vite";
import { cspFor } from "./scripts/csp.mjs";

// Aperçu de la construction sous la même règle de sécurité (CSP) que l'application Tauri (T4.3 1c, e2e/csp.spec.ts).
const cspPreview = process.env["TIMBAK_CSP_PREVIEW"] === "1";

// Port fixe attendu par Tauri (src-tauri/tauri.conf.json).
export default defineConfig({
  plugins: [react(), tailwindcss(), pdfjsAssets()],
  clearScreen: false,
  server: { port: 1420, strictPort: true },
  preview: {
    port: 1421,
    strictPort: true,
    headers: cspPreview ? { "Content-Security-Policy": cspFor(process.env["VITE_API_URL"] ?? "http://localhost:3000") } : {},
  },
});
