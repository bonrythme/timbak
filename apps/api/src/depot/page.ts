import { readFileSync } from "node:fs";

/*
 * Page de dépôt du client (T3.3 étape 2, ADR-042, option A de Nicolas) : HTML fixe, le même pour tous les dossiers.
 * Le jeton reste après le `#` (jamais envoyé dans l'adresse) ; `depot.js` le lit et l'envoie en en-tête. Tout ce qui
 * vient du dossier est affiché par `textContent` : aucun HTML produit à partir des données.
 */
export const DEPOT_PAGE_HTML = `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<title>Dépôt de pièces</title>
<link rel="stylesheet" href="/depot/assets/depot.css">
<script src="/depot/assets/depot.js" defer></script>
</head>
<body>
<main id="app">
<header id="head" hidden>
<h1 id="title"></h1>
<p id="by"></p>
</header>
<p id="status" role="status" aria-live="polite">Chargement…</p>
<ul id="pieces" hidden></ul>
<p id="info" class="info" hidden></p>
</main>
<noscript><p>Cette page a besoin de JavaScript pour envoyer vos pièces.</p></noscript>
</body>
</html>
`;

/** Fichiers de la page, lus une fois au démarrage : liste fermée, rien d'autre n'est servi. */
export const DEPOT_ASSETS: Readonly<Record<string, { type: string; body: string }>> = {
  "depot.js": { type: "text/javascript; charset=utf-8", body: readFileSync(new URL("./assets/depot.js", import.meta.url), "utf8") },
  "depot.css": { type: "text/css; charset=utf-8", body: readFileSync(new URL("./assets/depot.css", import.meta.url), "utf8") },
};
