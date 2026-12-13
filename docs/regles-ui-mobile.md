# Règles UI — Application Mobile TIMBAK (`apps/mobile`)

> Complète le `CLAUDE.md` racine et `docs/design-system.md`. Partage 100 % des composants UI et des tokens `packages/shared/styles/timbak.css` avec `apps/desktop`.

## 1. Stack & Deux Modes d'Usage
- **Shell :** Capacitor + React + TypeScript strict + Tailwind CSS + shadcn/ui + SQLite local hors-ligne.
- **Mode Terrain (rôle `FIELD` — Salarié) :**
  - Écran unique par `Mission` assignée (libellé adapté au code NAF : *Chantier, Intervention, Commande, Dossier*).
  - **2 boutons uniquement : Photo et Vocal.**
  - Aucune route ni aucun composant lié aux prix, marges, factures ou trésorerie n'est monté (le serveur filtre déjà via `FieldMissionDTO`).
- **Mode Dirigeant en déplacement (rôle `ADMIN`) :**
  - Briefing limité à 3 cartes, dictée vocale rapide, validation en 1 clic avec bandeau **[Annuler]** de 5 secondes.

## 2. Contraste Plein Soleil & Ergonomie Terrain (Non Négociables)
- **Contraste ≥ 7:1 obligatoire en Mode Terrain :**
  - Utiliser exclusivement `#FFFFFF` ou `#E3E3E3` sur fond `#131314` ou `#1E1F20`.
  - **Ne pas utiliser `--color-text-muted` (`#9AA0A6`)** sur les libellés fonctionnels en Mode Terrain (contraste insuffisant en plein soleil).
- **Taille de police :** `Inter` **≥ 16 px** partout (prioritaire sur les 14 px de la maquette marketing), `tabular-nums` sur tout montant affiché au dirigeant.
- **Ergonomie pouce (*Thumb Zone*) :**
  - Cibles tactiles **≥ 48 × 48 px** minimum (boutons Photo/Vocal largement dimensionnés en bas d'écran).
  - Barre d'action principale fixée en bas d'écran (`pb-safe`), avec marge inférieure suffisante pour ne rien masquer.
- **Sobriété :** Zéro pastille rouge numérique, zéro jargon (`OCR`, `Factur-X`, `DSP2`, `BIC`, `RLS`), textes 100 % français.

## 3. Hors-ligne & Synchronisation (ADR-008)
- **Remontées terrain (photos, vocaux, notes) :** écriture locale SQLite en ***append-only*** avec UUID généré côté client dès la capture.
- **Synchronisation automatique** dès le retour du réseau (file d'envoi résiliente avec indicateur discret « En attente de réseau » / « Envoyé »).
- **Brouillons dirigeant :** *Last-Write-Wins* (`updated_at`), jamais de numéro légal de facture généré hors-ligne.