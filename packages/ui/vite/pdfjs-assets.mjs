// @ts-check
import { createReadStream, readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

/*
 * Données de pdf.js empaquetées avec l'application (T3.3, ADR-041) : polices standard, encodages (CMaps), décodeurs
 * d'images et profil de couleurs, servis sous `/pdfjs/…` par l'application elle-même, jamais par un CDN.
 * Le décodeur de scripts (quickjs) n'est pas copié : les scripts des PDF ne sont jamais exécutés.
 */
const require = createRequire(import.meta.url);
const ROOT = path.dirname(require.resolve("pdfjs-dist/package.json"));
const DIRS = ["cmaps", "standard_fonts", "wasm", "iccs"];
const SKIP = /^(LICENSE|quickjs)/i;
const TYPES = { ".wasm": "application/wasm", ".js": "text/javascript", ".bcmap": "application/octet-stream", ".pfb": "application/octet-stream", ".ttf": "font/ttf", ".icc": "application/vnd.iccprofile" };

/** Fichiers à servir : `cmaps/Adobe-Japan1-0.bcmap` → chemin absolu. */
export function pdfjsFiles() {
  const out = new Map();
  for (const dir of DIRS) {
    for (const name of readdirSync(path.join(ROOT, dir))) {
      if (SKIP.test(name)) continue;
      const abs = path.join(ROOT, dir, name);
      if (statSync(abs).isFile()) out.set(`${dir}/${name}`, abs);
    }
  }
  return out;
}

/** @returns {import("vite").Plugin} */
export function pdfjsAssets() {
  const files = pdfjsFiles();
  return {
    name: "timbak-pdfjs-assets",
    configureServer(server) {
      server.middlewares.use("/pdfjs/", (req, res, next) => {
        const key = decodeURIComponent((req.url ?? "").split("?")[0] ?? "").replace(/^\/+/, "");
        const abs = files.get(key);
        if (!abs) return next();
        res.setHeader("content-type", TYPES[/** @type {keyof typeof TYPES} */ (path.extname(abs))] ?? "application/octet-stream");
        createReadStream(abs).pipe(res);
      });
    },
    generateBundle() {
      for (const [key, abs] of files) this.emitFile({ type: "asset", fileName: `pdfjs/${key}`, source: readFileSync(abs) });
    },
  };
}
