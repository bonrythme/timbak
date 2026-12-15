import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { pdfjsAssets } from "@timbak/ui/vite-pdfjs";
import { defineConfig } from "vite";

// Port fixe attendu par Tauri (src-tauri/tauri.conf.json).
export default defineConfig({
  plugins: [react(), tailwindcss(), pdfjsAssets()],
  clearScreen: false,
  server: { port: 1420, strictPort: true },
});
