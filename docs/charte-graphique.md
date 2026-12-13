# Charte Graphique & Design System — TIMBAK (V1)

> **Règle pour Claude :** Ce document est la référence visuelle et ergonomique officielle de **TIMBAK** (`apps/desktop` et `apps/mobile`). Il complète `packages/shared/styles/timbak.css` et intègre toutes les règles validées lors de l'audit UI/UX V1.

---

## 1. Identité Visuelle & Philosophie UX
- **Direction artistique :** *Chrome Dark* exclusif (mode sombre natif, sobre, professionnel, zéro surcharge visuelle).
- **Promesse émotionnelle :** Calme, clarté, maîtrise. L'interface rassure un dirigeant de TPE/micro-entreprise souvent néophyte en informatique.
- **Logo :** Monogramme « **T** » stylisé TIMBAK (`packages/shared/assets/`). Ne jamais utiliser d'icône étoile ou d'icône IA générique.
- **Règle des 3 secondes :** 1 écran = 1 intention, 1 seul bouton principal mis en avant (`rounded-full`), **3 cartes maximum** sur l'écran de synthèse.
- **Zéro anxiété :** Aucune pastille rouge numérique (badge de notification à chiffre), aucune alerte clignotante, aucun jargon comptable ou technique.

---

## 2. Palette de Couleurs & Tokens CSS

### Surfaces (Dark Mode Exclusif)
| Token CSS | Hex | Usage |
| :--- | :--- | :--- |
| `--color-chrome-bg` | `#131314` | Fond principal de l'application |
| `--color-chrome-panel` | `#18191A` | Panneau latéral de navigation (sidebar) |
| `--color-chrome-surface` | `#1E1F20` | Cartes, modales, blocs de contenu |
| `--color-chrome-elevated` | `#282A2C` | Élément actif, bouton secondaire, surélévation |
| `--color-chrome-hover` | `#333537` | État de survol et scrollbar |

### Bordures subtiles
- `--border-subtle` : `rgba(255, 255, 255, 0.06)` (séparateurs fins)
- `--border-card` : `rgba(255, 255, 255, 0.08)` (contour des cartes)
- `--border-strong` : `rgba(255, 255, 255, 0.10)` (modales et champs actifs)

### Textes
| Token CSS | Hex | Usage |
| :--- | :--- | :--- |
| `--color-text-primary` | `#FFFFFF` | Titres, montants principaux, texte prioritaire |
| `--color-text-body` | `#E3E3E3` | Corps de texte, libellés de menu, données métier |
| `--color-text-muted` | `#9AA0A6` | Métadonnées secondaires sur **Desktop uniquement** *(interdit sur les textes fonctionnels en Mode Terrain Mobile)* |

### Accents & Sémantique d'État
| Token CSS | Hex | Usage |
| :--- | :--- | :--- |
| `--color-accent-primary` | `#A8C7FA` | Bouton principal (CTA), lien actif |
| `--color-accent-hover` | `#D3E3FD` | Survol du bouton principal |
| `--color-accent-on-primary` | `#041E49` | Texte à l'intérieur du bouton principal `#A8C7FA` |
| `--color-status-success` | `#81C995` | OK / Payé / Complet / À jour / Synchronisé |
| `--color-status-pending` | `#FDD663` | En attente / À vérifier / Pièce manquante |
| `--color-status-warning` | `#F28B82` | Blocage réel ou erreur critique uniquement |
| `--color-status-purple` | `#C58AF9` | Accent secondaire rare (éléments IA) |

---

## 3. Typographie, Rayons & Animations

### Typographie
- **Police unique :** `Inter` (`system-ui, -apple-system, sans-serif`).
- **Taille minimale obligatoire :** **≥ 16 px** partout dans l'application (Desktop et Mobile).
- **Chiffres alignés :** Classe `.amount` (`font-variant-numeric: tabular-nums;`) obligatoire sur **tous** les montants, taux, dates et numéros de factures.
- **Contraste minimal :**
  - Desktop : **≥ 4.5:1**
  - Mobile Mode Terrain (plein soleil) : **≥ 7:1**

### Rayons (Material You)
- Cartes et modales : `28px` (`--radius-card`, `--radius-modal`)
- Barre de commande IA : `22px` (`--radius-prompt`)
- Blocs internes (aperçu signature, message) : `16px` (`--radius-inner`)
- Boutons principaux et badges d'état : `9999px` (`rounded-full`)

### Effet Comète (`.chrome-ai-glow`)
- **Règle stricte :** **Zéro animation ni halo lumineux permanent au repos.**
- Déclenchement **uniquement au clic** sur un bouton d'action ou une commande IA : 1 tour complet (`360°`) en `1.05s` puis fondu et suppression des classes après `1080 ms` (avec reflow `void el.offsetWidth`).
- Respect strict de `@media (prefers-reduced-motion: reduce)` (désactivation de la rotation).

---

## 4. Architecture de l'Interface Desktop (`apps/desktop`)

### Fenêtre & Navigation
- **Barre de titre native de l'OS** (Tauri v2) — jamais de boutons macOS/Windows dessinés en doublon.
- **Navigation latérale unique à gauche** (aucune barre d'onglets supérieure en double) :
  1. `Synthèse`
  2. `Devis & Factures`
  3. `Relances clients`
  4. `Trésorerie & TVA`
  5. `Dossiers administratifs` *(jamais « Dossiers primes »)*
  6. `Stock & Fournitures`
  7. `Contacts`
  8. `Paramètres & Signature`
- **Pied de barre latérale :** Indicateur discret de synchronisation locale : `✓ Sauvegarde locale active • Synchronisé` (ou `Brouillon local — prêt à synchroniser` hors-ligne). **Aucune mention bancaire en V1.**

### Écran « Synthèse » (Point du jour 07h30)
- **En-tête :** Salutation simple + rôle affiché discrètement à droite (`ADMIN • Dirigeant`).
- **Bloc prioritaire (3 cartes max) :**
  - Si rien d'urgent : une seule ligne calme (*« Tout est à jour. Disponible réel : 18 920 €. »*).
  - Sinon : 3 cartes maximum (ex. *Disponible réel*, *Facture en retard*, *Chantier terminé*), avec **1 seul bouton principal** mis en avant sur l'écran (les autres actions en bouton secondaire sobre).
- **Barre « Trésorerie & Provision » :** Jauge horizontale compacte comparant le Disponible net (`#81C995`) et la Provision TVA/URSSAF (`#A8C7FA`).
- **Tableau « Activité récente » :** 3 à 5 lignes maximum, colonnes alignées (`Document`, `Type`, `Description`, `Montant`, `Statut`).
- **Barre de commande IA (bas d'écran) :** Champ unique sobre (*« Dicter un devis ou demander une action… »*) avec bouton micro et bouton *Envoyer*. Pas de chips d'actions en lot (en V1, validation unitaire uniquement).
- **Bandeau d'annulation (`pending_actions`) :** Apparaît juste au-dessus de la barre basse pendant **5 secondes** après chaque validation : `Action programmée • [Annuler (5s)]`.

### Écran « Dossiers administratifs » & Modale de Signature (ADR-014 & ADR-016)
- **En-tête :** Titre `Dossiers administratifs` + bouton secondaire en haut à droite **`+ Importer un PDF à signer`** (pour CERFA mairie, contrats fournisseurs, etc.).
- **Liste des dossiers :** Cartes sobres indiquant le type de démarche (*Déclaration préalable Mairie*, *Dossier Consuel*, *Attestation TVA 10 %*, *Prime / Aide*), la référence et un badge d'état calme (`1 pièce manquante` en ambre, `Complet • Export ZIP` en vert, `À signer` en bleu).
- **Modale « Valider et signer avant envoi » :**
  Doit afficher **obligatoirement** dans cet ordre avant toute exécution :
  1. **Destinataire** exact (adresse e-mail ou téléphone)
  2. **Document & Montant** exacts
  3. **Message d'accompagnement** : bloc texte montrant le contenu exact de l'e-mail qui va partir
  4. **Signature et tampon d'entreprise** : aperçu visuel de la signature manuscrite du dirigeant + tampon automatique (raison sociale, SIRET, date du jour)
  5. **Actions :** 1 bouton secondaire `Annuler` à gauche, 1 bouton principal `Signer et envoyer` à droite.

---

## 5. Architecture de l'Interface Mobile (`apps/mobile`)

### Mode Terrain (Rôle `FIELD` — Salarié)
- **Isolation visuelle et serveur :** Aucun prix, aucune marge, aucune facture, aucune donnée de trésorerie ni signature dirigeant.
- **Contraste Plein Soleil (≥ 7:1) :** Utiliser uniquement `#FFFFFF` et `#E3E3E3` sur `#131314` / `#1E1F20`. **Ne jamais utiliser `#9AA0A6`** pour l'adresse, les tâches ou les libellés des boutons.
- **Structure d'écran unique :**
  - En-tête : Logo TIMBAK + nom du chantier/mission + prénom du salarié.
  - Carte centrale : Libellé métier adapté au NAF (*Mission / Chantier / Intervention*), adresse, liste courte des étapes.
  - **Zone pouce (*Thumb Zone*, bas d'écran avec `pb-safe`) :** **2 gros boutons uniquement** (hauteur généreuse, cibles **≥ 48 × 48 px**) :
    1. **`PHOTO`** (contour/icône vert doux `#81C995`) — *Prendre une photo de fin de chantier*
    2. **`VOCAL`** (contour/icône bleu `#A8C7FA`) — *Enregistrer un compte-rendu vocal*
  - Pied d'écran : Indicateur hors-ligne discret (`✓ Mode Terrain • Hors-ligne actif`).

### Mode Dirigeant en déplacement (Rôle `ADMIN`)
- Mêmes règles que le Desktop, adaptées au format vertical : 3 cartes max, dictée vocale rapide, validation en 1 clic avec bandeau `[Annuler (5s)]` en bas d'écran.

---

## 6. Règles Rédactionnelles & Mots Interdits
- **Langue :** 100 % français, ton direct, calme et protecteur.
- **Vocabulaire métier adaptatif :** Le mot `Mission` s'adapte au code NAF (*Chantier, Intervention, Commande, Dossier*).
- **Mots strictement interdits à l'écran :** `OCR`, `Factur-X`, `DSP2`, `BIC`, `RLS`, `LLM`, `Prompt`, `Token`, `Webhook`, et tout jargon comptable ou informatique.