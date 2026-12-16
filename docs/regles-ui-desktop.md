# Règles UI — Application Desktop TIMBAK (`apps/desktop`)

> Complète le `CLAUDE.md` racine et `docs/design-system.md`. En cas de conflit sur la taille de police ou le contraste, ce fichier fait foi pour l'application métier.

## 1. Stack & Périmètre
- **Shell :** Tauri v2 (auto-updater, stockage local via plugin officiel SQLite). **Aucune logique métier en Rust.**
- **UI :** React + TypeScript strict + Tailwind CSS + shadcn/ui + `packages/shared/styles/timbak.css`.
- **Rôle principal :** Interface de pilotage du dirigeant (`ADMIN`).

## 2. Direction Artistique TIMBAK (Dark Mode Exclusif)
*Valeurs depuis T4.4 (ADR-050) ; `packages/shared/styles/timbak.css` fait foi.*
- **Surfaces :** fond `#0E0F11`, barre latérale `#121316`, cartes `#16181C`, éléments surélevés/actifs `#1D2026`, survol `#23262D`. Filets de 1 px (`rgba(255,255,255,0.07)` / `0.11`), aucune ombre portée.
- **Accent principal :** `#A8C7FA` (survol `#C2D8FC`) avec texte `#0B1220`.
- **Textes :** `#F4F5F7` (titres), `#E3E3E3` (corps), `#A1A7B3` (secondaire), `#868D9B` (discret, ≥ 4,5:1).
- **États (calmes, zéro pastille rouge à chiffre) :**
  - OK / Payé / À jour : `#6EE7B7`
  - En attente / À vérifier : `#FCD34D`
  - Blocage réel uniquement : `#FCA5A5`
- **Logo :** logo officiel horizontal (`packages/shared/assets/brand/timbak-logo.svg`) en haut de la barre latérale, à la connexion et en tête d'écran sous 1024 px ; monogramme « T » pour les icônes. Jamais d'icône étoile générique.
- **Police :** Inter embarquée (aucun chargement depuis Internet).
- **Animations :** aucune animation permanente ; l'effet « comète » est retiré.

## 2 bis. Coque et gabarit (T4.4, ADR-050)
- **Barre latérale** de 252 px toujours visible dès 1024 px de large ; sa zone centrale défile si la fenêtre est basse ; « Mon équipe », « Réglages » et « Me déconnecter » restent en bas.
- **`Ctrl + K` / `⌘ + K`** (ou le bouton « Aller à un écran ou chercher ») : aller à un écran, créer, chercher un client, un numéro ou un montant (`GET /search`).
- **Fiches et listes (`Page`) :** en-tête fixe de 64 px avec le titre et **l'unique bouton principal en haut à droite** (seul le bouton déjà principal y monte ; aucun bouton ajouté, aucun rôle changé) ; sur les fiches, inspecteur de 340 px à droite collé sous l'en-tête ; autres boutons sous le contenu. Sous 1024 px : une colonne, bouton principal en bas.
- **Fiche chantier :** photos en grille 4/3 (3 par ligne, clic pour agrandir), citation de ce qu'a dit le salarié, lecteur vocal (Écouter/Pause 48 px, onde, flèches ← → de 5 s, compteur `0:12 / 0:45`).

## 3. Règles UX Anti-Surcharge Mentale
- **Règle des 3 secondes :** 1 écran = 1 intention, 1 seul bouton principal (`rounded-full`), **3 cartes maximum** sur le briefing d'accueil.
- **Lisibilité :** Police `Inter` **≥ 16 px** partout dans l'application, classe `tabular-nums` sur tous les montants, contraste **≥ 4.5:1**.
- **Approbation `pending_actions` :**
  - Afficher systématiquement le **destinataire**, le **montant** et le **texte exacts** avant validation.
  - Après clic sur **Valider**, afficher un bandeau **[Annuler]** pendant **5 secondes** (relié à `POST /actions/:id/cancel`).
- **Zéro jargon :** Interface 100 % en français. Mots strictement interdits à l'écran : `OCR`, `Factur-X`, `DSP2`, `BIC`, `RLS`, et tout terme comptable/technique.

## 4. Hors-ligne
- Stockage local SQLite uniquement pour les brouillons (`local_draft_id`) et le cache de lecture.
- **Jamais** d'attribution de numéro de facture côté client ni d'envoi externe hors-ligne : indiquer sobrement « Brouillon local — prêt à synchroniser ».