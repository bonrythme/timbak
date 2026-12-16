# Charte Graphique & Design System — TIMBAK (V1)

> **Règle pour Claude :** Ce document est la référence visuelle et ergonomique officielle de **TIMBAK** (`apps/desktop` et `apps/mobile`). Il complète `packages/shared/styles/timbak.css` et intègre toutes les règles validées lors de l'audit UI/UX V1.
>
> **Mise à jour T4.4 (16/12/2026, ADR-050) :** surfaces charbon, filets de 1 px, police Inter embarquée, barre latérale, palette `Ctrl + K`, gabarit de fiche en 2 colonnes, lecteur vocal. Les valeurs ci-dessous sont celles de `timbak.css`. **Le Mode Terrain garde ses valeurs d'avant T4.4** (§ 5).

---

## 1. Identité Visuelle & Philosophie UX
- **Direction artistique :** *Chrome Dark* exclusif (mode sombre natif, sobre, professionnel, zéro surcharge visuelle).
- **Promesse émotionnelle :** Calme, clarté, maîtrise. L'interface rassure un dirigeant de TPE/micro-entreprise souvent néophyte en informatique.
- **Logo :** logo officiel TIMBAK (`packages/shared/assets/brand/timbak-logo.svg`, version horizontale) et monogramme « **T** » (`timbak-mark.svg`, icônes des applications sur fond `#0E0F11`). Ne jamais utiliser d'icône étoile ou d'icône IA générique.
- **Règle des 3 secondes :** 1 écran = 1 intention, 1 seul bouton principal mis en avant (`rounded-full`), **3 cartes maximum** sur l'écran de synthèse.
- **Zéro anxiété :** Aucune pastille rouge numérique (badge de notification à chiffre), aucune alerte clignotante, aucun jargon comptable ou technique.

---

## 2. Palette de Couleurs & Tokens CSS

### Surfaces (Dark Mode Exclusif)
| Token CSS | Hex | Usage |
| :--- | :--- | :--- |
| `--bg-app` (`bg-app`) | `#0E0F11` | Fond principal de l'application, en-têtes fixes |
| `--bg-sidebar` | `#121316` | Barre latérale de navigation |
| `--bg-surface` (`bg-surface`) | `#16181C` | Cartes, modales, blocs de contenu |
| `--bg-elevated` (`bg-elevated`) | `#1D2026` | Élément actif, bouton secondaire, citation d'un vocal |
| `--bg-hover` | `#23262D` | État de survol |

*Les anciens noms (`chrome-bg`, `chrome-surface`…) restent valables : ils pointent vers ces valeurs.*

### Bordures subtiles
Filets de **1 px**, jamais d'ombre portée :
- `--border-subtle` : `rgba(255, 255, 255, 0.07)` (séparateurs, bas des en-têtes fixes)
- `--border-default` (`border-line`, ancien `--border-card`) : `rgba(255, 255, 255, 0.11)` (cartes, champs, photos)
- `--border-hover` : `rgba(255, 255, 255, 0.18)` (survol)
- `--border-focus` : `rgba(168, 199, 250, 0.55)` (focus clavier)

### Textes
| Token CSS | Hex | Usage |
| :--- | :--- | :--- |
| `--text-primary` | `#F4F5F7` | Titres, montants principaux, texte prioritaire |
| `--text-body` | `#E3E3E3` | Corps de texte, données métier |
| `--text-secondary` | `#A1A7B3` | Libellés de la barre latérale, compteur du lecteur vocal |
| `--text-muted` | `#868D9B` | Métadonnées secondaires sur **Desktop uniquement** (≥ 4,5:1 sur toutes les surfaces) *(interdit sur les textes fonctionnels en Mode Terrain Mobile)* |

### Accents & Sémantique d'État
| Token CSS | Hex | Usage |
| :--- | :--- | :--- |
| `--accent` (`bg-accent`) | `#A8C7FA` | Bouton principal (CTA), entrée active, bouton Lecture du lecteur vocal |
| `--accent-hover` | `#C2D8FC` | Survol du bouton principal |
| `--accent-text` | `#0B1220` | Texte à l'intérieur du bouton principal |
| `--ok-text` (`text-status-success`) | `#6EE7B7` | OK / Payé / Complet / À jour / Synchronisé |
| `--warn-text` (`text-status-pending`) | `#FCD34D` | En attente / À vérifier / Pièce manquante |
| `--danger-text` (`text-status-warning`) | `#FCA5A5` | Blocage réel ou erreur critique uniquement |

---

## 3. Typographie, Rayons & Animations

### Typographie
- **Police unique :** `Inter`, **embarquée** dans l'application (`packages/shared/styles/fonts/`, licence OFL, rien chargé depuis Internet), y compris en Mode Terrain ; repli `system-ui, -apple-system, sans-serif`.
- **Taille minimale obligatoire :** **≥ 16 px** partout dans l'application (Desktop et Mobile).
- **Chiffres alignés :** Classe `.amount` (`font-variant-numeric: tabular-nums;`) obligatoire sur **tous** les montants, taux, dates et numéros de factures.
- **Contraste minimal :**
  - Desktop : **≥ 4.5:1**
  - Mobile Mode Terrain (plein soleil) : **≥ 7:1**

### Rayons (Material You)
- Cartes et modales : `14px` (`--radius-lg`, ancien `--radius-card`)
- Blocs internes, photos, lecteur vocal : `12px` (`--radius-md`, ancien `--radius-inner`)
- Petits éléments (piste du lecteur, entrées de la barre) : `8px` (`--radius-sm`)
- Boutons principaux et badges d'état : `9999px` (`rounded-full`)
- *Mode Terrain : rayons d'avant T4.4 (28 px / 16 px), inchangés.*

### Animations
- **Zéro animation ni halo lumineux permanent au repos.** L'effet « comète » (jamais utilisé) est retiré en T4.4.
- Transitions courtes (`--transition-fast`, 150 ms) sur les survols ; `@media (prefers-reduced-motion: reduce)` respecté.

---

## 4. Architecture de l'Interface Desktop (`apps/desktop`)

### Fenêtre & Navigation
- **Barre de titre native de l'OS** (Tauri v2) — jamais de boutons macOS/Windows dessinés en doublon.
- **Barre latérale unique à gauche, 252 px, toujours visible** à partir de 1024 px de large (aucune barre d'onglets supérieure en double). En haut : logo, puis le bouton « Aller à un écran ou chercher » (`Ctrl + K` / `⌘ + K`). Au centre, en 3 groupes (la zone défile si la fenêtre est basse) :
  1. Accueil, Demandes, Mon planning, Mes chantiers *(libellé du métier)*
  2. Mes devis, Mes factures, Mes clients, Mon catalogue
  3. Mes chiffres *(micro-entreprise)*, Analyse d'activité, Mes frais, Factures reçues, Ma banque, `Dossiers administratifs` *(jamais « Dossiers primes »)*, Signer un document, Mes déclarations *(si raccordé)*, Pour le comptable
  - En bas, fixes : Mon équipe, Réglages, Me déconnecter.
- Hors connexion : les entrées qui exigent le serveur sont grisées. **Aucune mention bancaire en V1, aucune pastille à chiffre.**
- Sous 1024 px : pas de barre, une colonne et le logo en tête d'écran (comme sur téléphone).

### Fiches et listes (gabarit `Page`, ADR-050)
- **En-tête fixe** (64 px, fond `--bg-app`, filet du bas) : titre à gauche, **le seul bouton principal de l'écran en haut à droite**. Aucun bouton n'est ajouté ni ne change de rôle : seul le bouton déjà principal monte dans l'en-tête ; un écran sans bouton principal n'en a pas.
- **Fiches** (devis signé, facture, chantier, dossier administratif, client, demande) : le contenu à gauche, un **inspecteur de 340 px** à droite (état, dates, coordonnées, liens), collé sous l'en-tête pendant le défilement. Les autres boutons restent sous le contenu.
- **Listes** (devis, factures, clients, demandes, chantiers, dossiers) : même en-tête, une colonne.
- Sous 1024 px : une colonne, l'inspecteur sous le contenu, le bouton principal en bas (règle Mobile).
- **Remontées d'un chantier :** photos en grille (3 par ligne sur ordinateur, 2 sur téléphone), format 4/3, rayon 12 px, filet de 1 px ; un clic agrandit la photo sur toute la largeur. Ce qu'a dit le salarié s'affiche en citation (filet bleu à gauche).
- **Lecteur vocal** (fiche du dirigeant seulement, jamais en Mode Terrain) : bouton Écouter/Pause rond de 48 px, onde de 48 barres calculée sur l'appareil (simple barre si le fichier ne se lit pas), clic ou flèches ← → (5 s) pour se déplacer, compteur `0:12 / 0:45` en chiffres alignés.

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