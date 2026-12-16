import { readFileSync } from "node:fs";

/*
 * Page du lien de demande (T4.1 étape 2, ADR-045), au niveau de la page de dépôt (ADR-042) : HTML fixe, le même pour
 * toutes les entreprises. Le jeton reste après le `#` ; `demande.js` le lit et l'envoie en en-tête `X-Demande-Token`.
 * Tout ce qui vient du serveur est affiché par `textContent` : aucun HTML produit à partir des données.
 */
export const DEMANDE_PAGE_HTML = `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<title>Votre demande</title>
<link rel="stylesheet" href="/demande/assets/demande.css">
<script src="/demande/assets/demande.js" defer></script>
</head>
<body>
<main id="app">
<header id="head" hidden>
<h1>Votre demande</h1>
<p id="by"></p>
</header>
<p id="status" role="status" aria-live="polite">Chargement…</p>
<form id="form" hidden novalidate>
<fieldset id="items-box" hidden>
<legend>Ce dont vous avez besoin</legend>
<ul id="items"></ul>
</fieldset>
<label for="other">Autre chose ?</label>
<textarea id="other" name="other" rows="2" maxlength="500"></textarea>
<label for="details">Précisions (facultatif)</label>
<textarea id="details" name="details" rows="4" maxlength="2000"></textarea>
<fieldset>
<legend>Pour quand ?</legend>
<label class="choice"><input type="radio" name="when" value="ASAP" checked> Dès que possible</label>
<label class="choice"><input type="radio" name="when" value="SEMAINE"> Cette semaine</label>
<label class="choice"><input type="radio" name="when" value="MOIS"> Ce mois-ci</label>
<label class="choice"><input type="radio" name="when" value="DATE"> À une date précise</label>
<input id="date" name="date" type="date" hidden aria-label="Date souhaitée">
</fieldset>
<fieldset>
<legend>Vos coordonnées</legend>
<label for="name">Nom</label>
<input id="name" name="name" type="text" maxlength="120" autocomplete="name" required>
<label for="phone">Téléphone</label>
<input id="phone" name="phone" type="tel" maxlength="30" autocomplete="tel" inputmode="tel">
<label for="email">Email</label>
<input id="email" name="email" type="email" maxlength="254" autocomplete="email">
<p class="hint">Un téléphone ou un email suffit.</p>
<label for="address">Adresse (facultatif)</label>
<input id="address" name="address" type="text" maxlength="300" autocomplete="street-address">
</fieldset>
<div class="trap" aria-hidden="true">
<label for="website">Ne pas remplir</label>
<input id="website" name="website" type="text" tabindex="-1" autocomplete="off">
</div>
<p id="error" class="error" role="alert" hidden></p>
<button id="send" type="submit" class="primary">Envoyer ma demande</button>
</form>
<p id="info" class="info" hidden></p>
</main>
<noscript><p>Cette page a besoin de JavaScript pour envoyer votre demande.</p></noscript>
</body>
</html>
`;

/** Ligne d'information sous le formulaire (texte exact validé par Nicolas le 16/12). */
export const demandeInfoLine = (companyName: string) =>
  `Vos coordonnées sont transmises à ${companyName} pour répondre à votre demande ; vos précisions peuvent être lues par un outil automatique hébergé en Europe et sont gardées 12 mois au plus sans suite.`;

/** Fichiers de la page, lus une fois au démarrage : liste fermée, rien d'autre n'est servi. */
export const DEMANDE_ASSETS: Readonly<Record<string, { type: string; body: string }>> = {
  "demande.js": { type: "text/javascript; charset=utf-8", body: readFileSync(new URL("./assets/demande.js", import.meta.url), "utf8") },
  "demande.css": { type: "text/css; charset=utf-8", body: readFileSync(new URL("./assets/demande.css", import.meta.url), "utf8") },
};
