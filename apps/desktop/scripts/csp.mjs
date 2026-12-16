#!/usr/bin/env node
/**
 * Règles de sécurité du contenu (CSP) de l'application Desktop (T4.3 1c, ADR-049). Une seule source :
 * - `tauri.conf.json` porte `cspFor("http://localhost:3000")` (construction locale) — vérifié par e2e/csp.spec.ts ;
 * - la construction des pilotes passe `node scripts/csp.mjs <adresse de l'API>` à `tauri build --config` ;
 * - l'aperçu des tests e2e (TIMBAK_CSP_PREVIEW=1) sert la même règle en en-tête.
 *
 * Tauri ajoute lui-même ses empreintes et nonces aux scripts et styles embarqués (doc v2 « Content Security
 * Policy ») : aucun 'unsafe-inline' ici (il serait annulé par ces nonces, et React pose ses styles par le DOM).
 */

/** Adresse de l'API → origine seule ; refuse tout ce qui n'est pas http(s) sans chemin exotique. */
export function apiOrigin(apiUrl) {
  const u = new URL(apiUrl);
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error(`adresse de l'API invalide : ${apiUrl}`);
  return u.origin;
}

/** Règle de production : seulement l'application elle-même, son pont Tauri (ipc) et l'API. */
export function cspFor(apiUrl) {
  return [
    "default-src 'self'",
    // Lecteur PDF (pdf.js) : WebAssembly pour certaines images de documents.
    "script-src 'self' 'wasm-unsafe-eval'",
    // Lecteur vocal, photos, PDF générés : fichiers locaux `blob:` (note de la PR 4b, ADR-050).
    `connect-src 'self' ipc: http://ipc.localhost ${apiOrigin(apiUrl)} blob:`,
    "img-src 'self' blob: data:",
    "media-src 'self' blob:",
    "font-src 'self'",
    "style-src 'self'",
    "worker-src 'self' blob:",
    // Facture reçue affichée dans un cadre à partir d'un fichier local.
    "frame-src blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/** Développement (`tauri dev`) : Vite sert le code et ses styles en ligne, avec rechargement par websocket. */
export function devCspFor(apiUrl) {
  return cspFor(apiUrl)
    .replace("script-src 'self' 'wasm-unsafe-eval'", "script-src 'self' 'wasm-unsafe-eval' 'unsafe-inline'")
    .replace("style-src 'self'", "style-src 'self' 'unsafe-inline'")
    .replace("connect-src 'self'", "connect-src 'self' ws://localhost:1420");
}

// Ligne de commande : `node scripts/csp.mjs https://api.timbak.app` → configuration à passer à `tauri build --config`.
if (import.meta.url === `file://${process.argv[1]}`) {
  const url = process.argv[2];
  if (!url) {
    console.error("usage : node scripts/csp.mjs <adresse de l'API>");
    process.exit(2);
  }
  process.stdout.write(JSON.stringify({ app: { security: { csp: cspFor(url), devCsp: devCspFor(url) } } }));
}
