# Règles UI — Application Desktop TIMBAK (`apps/desktop`)

> Complète le `CLAUDE.md` racine et `docs/design-system.md`. En cas de conflit sur la taille de police ou le contraste, ce fichier fait foi pour l'application métier.

## 1. Stack & Périmètre
- **Shell :** Tauri v2 (auto-updater, stockage local via plugin officiel SQLite). **Aucune logique métier en Rust.**
- **UI :** React + TypeScript strict + Tailwind CSS + shadcn/ui + `packages/shared/styles/timbak.css`.
- **Rôle principal :** Interface de pilotage du dirigeant (`ADMIN`).

## 2. Direction Artistique TIMBAK (Dark Mode Exclusif)
- **Surfaces :** Fond `#131314`, panneau latéral `#18191A`, cartes `#1E1F20`, éléments surélevés/actifs `#282A2C`.
- **Accent principal :** `#A8C7FA` (survol `#D3E3FD`) avec texte `#041E49`.
- **États (calmes, zéro pastille rouge à chiffre) :**
  - OK / Payé / À jour : `#81C995`
  - En attente / À vérifier : `#FDD663`
  - Blocage réel uniquement : `#F28B82`
- **Logo :** Utiliser le monogramme « T » TIMBAK (`packages/shared/assets/`), jamais d'icône étoile générique.
- **Effet Comète (`.chrome-ai-glow`) :** Réservé uniquement au clic sur un bouton d'action ou une commande IA (1 tour `360°` puis suppression des classes après `1080 ms` avec reflow `void el.offsetWidth`). Jamais d'animation permanente au repos.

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