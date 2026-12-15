import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { pdfjsAssets } from "@timbak/ui/vite-pdfjs";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), tailwindcss(), pdfjsAssets()],
  clearScreen: false,
  server: { port: 5174, strictPort: true },
});
