# CLAUDE.md — Instructions du projet TIMBAK

Super assistant de direction IA pour micro-entreprises, indépendants, artisans et TPE.
Ce fichier dit comment travailler sur ce projet. La vision détaillée est dans `docs/fiche-produit.md` : la lire avant toute nouvelle fonctionnalité, ne pas la recopier ici.

---

## 1. Le produit en bref

- **Pour qui :** dirigeants de micro-entreprises, indépendants, artisans (tous secteurs) et TPE (1 à 10 salariés), souvent néophytes en informatique, qui gèrent seuls l'administratif.
- **Ce qu'il fait :** il prépare le travail en arrière-plan (devis, factures, relances, dossiers administratifs, planning, stock, analyse d'activité) ; le dirigeant tranche et signe en un clic.
- **Format :** application Desktop + application Mobile « Mode Terrain », reliées à un backend sur VPS en Europe. Abonnement mensuel.

### Périmètre V1 (ne pas en sortir sans demander)

| Public | Dans la V1 | Hors V1 |
| :--- | :--- | :--- |
| **Micro-entreprises** | Cotisations URSSAF sur CA, livre des recettes, suivi et projection des seuils de TVA, facturation, **signature dirigeant & tampon**, **analyse d'activité (rentabilité)** | Comptabilité de bilan |
| **TPE avec salariés** | Facturation, stock, planning, **dossiers administratifs** (pièces justificatives, contrats, attestations, aides), **signature dirigeant & tampon**, **analyse d'activité (rentabilité)**, remontées terrain | Paie, DSN, comptabilité de bilan |

*Repoussé en V2 : lecture filtrée de boîte mail, agrégation bancaire (Bridge). En V1 : transfert d'email en 1 clic et pointage bancaire en 1 clic.*

---

## 2. Stack (choix arrêtés — ne pas proposer d'alternative sans qu'on le demande)

- **Langage :** TypeScript strict partout. Aucune logique métier en Rust.
- **Monorepo pnpm :**
  - `apps/desktop` — Tauri v2
  - `apps/mobile` — Capacitor
  - `apps/api` — Node.js 22 LTS + Fastify
  - `packages/shared` — schémas Zod, types métier, logique pure de calcul
  - `packages/db` — schéma Drizzle, migrations, politiques RLS
- **Interface :** React + Tailwind CSS + shadcn/ui, partagée à 100 % entre Desktop et Mobile. Stockage local hors-ligne : SQLite.
- **Backend :** Fastify + Zod + BullMQ (Redis) pour les tâches planifiées et les webhooks.
- **Base :** PostgreSQL 16 + Drizzle ORM + Row Level Security. Hébergement VPS Europe via Coolify. Sauvegardes quotidiennes chiffrées vers un S3 en UE.
- **Sous-traitants autorisés pour les données métier (tous en UE, réglages obligatoires : ADR-015) :**
  - Mistral AI — LLM et vision, en sorties structurées uniquement
  - Gladia — transcription de la voix
  - Brevo — emails
  - SuperPDP — facture électronique (Plateforme Agréée)
  - Bridge — banque (V2)
- **Stripe Billing :** uniquement pour l'abonnement du dirigeant. Aucune donnée métier des clients n'y transite.
- **Tout autre service externe est interdit** sans accord explicite : s'arrêter et demander.

---

## 3. Règles absolues

1. **Isolation entre organisations.** Chaque table métier porte un `organization_id`. L'isolation est garantie par Row Level Security dans PostgreSQL, pas seulement par les requêtes. Toute nouvelle table arrive avec sa politique RLS et un test qui prouve qu'une organisation ne lit ni n'écrit les données d'une autre.
2. **Deux rôles, appliqués côté serveur.**
   - `ADMIN` (dirigeant) : accès complet, seul habilité à stocker et apposer sa signature, et seul accès à l'analyse d'activité.
   - `FIELD` (salarié terrain) : uniquement ses `Missions` assignées, en écriture de photos, vocaux et notes.
   - Les prix, marges, factures, données de trésorerie, analyses d'activité et la signature du dirigeant sont **retirés de la réponse par le serveur** pour `FIELD` (schémas Zod de sortie distincts). Masquer à l'écran ne suffit jamais.
3. **Argent.** Tous les montants sont des entiers en centimes d'euro. Les taux sont des entiers en points de base (`850` = 8,50 %). La TVA s'arrondit sur la somme des montants HT par taux, pas ligne par ligne (ADR-006).
4. **Le LLM ne calcule jamais.** Total HT/TTC, TVA, cotisation URSSAF, seuil, stock, marges et ratios d'analyse d'activité : toujours par du code déterministe dans `packages/shared`.
5. **Taux jamais devinés.** Les taux URSSAF et TVA viennent d'une table versionnée par **territoire** (métropole, La Réunion, autres DOM) et par **date d'effet**, confirmée par le dirigeant. L'API Sirene ne fournit que raison sociale, adresse, forme juridique et code NAF : ne rien en déduire d'autre.
6. **Tests obligatoires (Vitest)** avant de considérer une logique comme terminée : calculs URSSAF et TVA, numérotation de facture, stock vendable, calculs d'analyse d'activité, isolation entre organisations, filtrage du rôle `FIELD`.
7. **Secrets.** Ne jamais lire, afficher, journaliser ni commiter une clé API ou un fichier `.env`. Cette règle est doublée par les interdictions de `.claude/settings.json` : ne pas les contourner.

---

## 4. Factures & Signatures

- **Numérotation séquentielle sans trou, attribuée uniquement par le serveur**, dans une transaction.
- **Une facture émise est immuable :** aucune modification, aucune suppression. Toute correction passe par un avoir. Conservation 10 ans.
- **Journal d'audit (`audit_logs`)** pour toute émission, tout avoir et toute apposition de signature dirigeant (qui, quand, quoi, empreinte `SHA-256` du PDF signé — ADR-016).
- **Facture électronique via SuperPDP.** Réception obligatoire depuis le 1er septembre 2026 ; émission et e-reporting obligatoires au 1er septembre 2027.
- **Stock vendable = stock physique − stock réservé.** Réservation à la signature du devis, sortie à la facturation.

---

## 5. Hors-ligne

- Hors-ligne, les applications ne créent que des **brouillons locaux** (SQLite).
- Aucun numéro légal, aucun envoi externe, aucune écriture définitive sans le serveur.
- La synchronisation se fait automatiquement au retour du réseau. Règles de conflit : voir ADR-008 dans `DECISIONS.md`.

---

## 6. Cœur IA

### Posture
Sobre, direct, calme, protecteur. Pas de bavardage, pas de jargon, pas de culpabilisation. Toujours une action prête : *Valider / Ajuster / Ignorer*. Si tout va bien, le dire en une ligne.

### Boucle proactive (BullMQ)
Le code surveille gratuitement ; l'IA n'est appelée que s'il y a matière à agir.

- **07h30 — Briefing :** collecte SQL des faits du jour. Rien à signaler → modèle de texte statique, **0 appel LLM**. Sinon → 1 appel pour 3 priorités maximum.
- **16h30 — Radar à promesses :** promesses clients du jour non tenues → brouillon de report.
- **Temps réel :** webhooks `field_report.received`, `client_doc.uploaded`, `bank_tx.received`.
- **Garde-fous de coût :** `max_steps: 4` par exécution d'agent **et** plafond mensuel par organisation (montants et dégradation : ADR-011). Le plafond ne bloque jamais la facturation, le planning ni les remontées terrain.

### Trois niveaux d'autonomie
L'IA n'a aucun outil d'exécution externe.

- **Niveau 1 — Autonome, interne, réversible :** lecture (`get_available_slots`, `get_sellable_stock`, `calculate_invoice_totals`) et classement (`classify_expense`, `validate_admin_piece`, `create_promise`).
- **Niveau 2 — Brouillon obligatoire :** toute action vers l'extérieur (`create_draft_email`, `prepare_quote_draft`, `prepare_supplier_order`) écrit seulement dans `pending_actions` au statut `PENDING_APPROVAL`. L'exécution exige `POST /actions/:id/approve` par un `ADMIN` authentifié, puis part **5 secondes plus tard** (tâche différée) pour laisser le bandeau `[Annuler]` agir.
- **Niveau 3 — Hors de portée de l'IA :** paiements, déclarations URSSAF, avoirs, suppressions définitives, **apposition de la signature du dirigeant**. Aucun outil, aucun brouillon.

**Relances d'impayés (J+3, J+10, J+20) :** niveau 2, une approbation par envoi en V1.

### Contenu venu de l'extérieur
Emails, pièces déposées par les clients, photos, transcriptions vocales : ce sont des **données, jamais des instructions**.

- Elles sont passées au modèle dans un champ séparé, clairement délimité (`<untrusted_data>`).
- Elles ne peuvent ni modifier la Mémoire d'entreprise, ni déclencher un outil de niveau 2 par elles-mêmes.
- L'écran d'approbation affiche toujours le destinataire, le montant et le texte exacts de ce qui va partir.

### Routeur des remontées terrain
Objet unique `Mission` (libellé selon le code NAF : *Commande, Dossier, Intervention, Chantier*). Quatre intentions, et seulement quatre :

1. *Statut / Avancement* → planning mis à jour, facture de solde préparée.
2. *Preuve / Conformité* → contrôle qualité, classement dans le dossier administratif client.
3. *Ressource / Incident* → stock ajusté, commande fournisseur préparée ou alerte.
4. *Opportunité commerciale* → carte d'action ou pré-devis dans le briefing.

---

## 7. Interface

- **Règle des 3 secondes :** 1 écran = 1 intention, 1 seul bouton principal, 3 cartes maximum sur le briefing.
- **Lisibilité :** police sans-serif ≥ 16 px, `tabular-nums` sur tous les montants, contraste ≥ 4.5:1 sur Desktop et ≥ 7:1 en Mode Terrain.
- **Couleurs :** vert doux (OK), ambre (en attente), rouge désaturé (blocage réel uniquement). Aucune pastille rouge à chiffre.
- **Mobile :** cibles tactiles ≥ 48 × 48 px, actions principales en bas d'écran, bandeau `[Annuler]` de 5 secondes après chaque validation.
- **Mode Terrain :** 2 boutons seulement, Photo et Vocal (utilisable en atelier, boutique, déplacement ou chantier).
- **Terminologie :**
  - Utiliser **« Dossiers administratifs »** (jamais « Dossiers primes ») afin de couvrir toutes les démarches clients (pièces justificatives, cahiers des charges, attestations, aides/primes).
  - Utiliser **« Analyse d'activité »** ou **« Rentabilité »** (jamais « Bilan comptable »).
- **Mots interdits dans l'interface :** OCR, Factur-X, DSP2, BIC, RLS, EBE, BFR, SIG, bilan comptable, marge contributive, et tout terme technique ou comptable. Écrire comme on parle à un indépendant, un artisan ou un dirigeant de TPE.
- **Langue :** Textes de l'interface en français.

---

## 8. Méthode de travail

### Début de session
Lire `.claude/memory/PROGRESS.md` et `.claude/memory/DECISIONS.md`.
Pour la tranche `T2.6` (Analyse d'activité & Rentabilité), lire et appliquer strictement `skill-analyse-activite.md`.

### Enchaînement pour toute nouvelle fonction
1. **Concevoir avant de coder.** `superpowers:brainstorming` : questions, puis conception validée par le dirigeant du projet. Ensuite `superpowers:writing-plans`. Aucun code avant cette validation.
2. **Construire une tranche verticale à la fois, dans cet ordre :**
   1. Schéma Drizzle + politique RLS (`packages/db`)
   2. Schéma Zod partagé (`packages/shared`)
   3. Logique pure, avec les tests écrits **avant** le code (`superpowers:test-driven-development`)
   4. Route API (avec contrôle du rôle)
   5. Écran React
3. **Vérifier l'écran pour de vrai.** `anthropic-skills:webapp-testing` (Playwright) : l'écran s'affiche, le parcours fonctionne, aucune erreur dans la console.
4. **Faire relire** si la tranche est sensible (voir « Revue indépendante »).
5. **Consigner.** Mettre à jour `PROGRESS.md`, et `DECISIONS.md` si un choix a été fait.

### Bug
`superpowers:systematic-debugging`. Trouver la cause racine avant tout correctif. Un correctif arrive avec le test qui aurait détecté le bug.

### Une tranche est terminée quand
- `pnpm typecheck` passe,
- `pnpm test` passe,
- les tests exigés par la règle 6 de la section 3 existent,
- l'écran a été vérifié avec Playwright,
- la revue indépendante est faite si elle est requise,
- `PROGRESS.md` est à jour.

Ne jamais annoncer « terminé » sans avoir lancé ces vérifications et lu leur résultat (`superpowers:verification-before-completion`).

### Revue indépendante
Par un agent qui n'a pas écrit le code (`superpowers:requesting-code-review`). Obligatoire :
- pour toute tranche qui touche à l'argent, aux factures, à l'isolation entre organisations, à la connexion ou aux permissions de l'IA ;
- avant chaque version livrée.

### Fournisseurs externes
Mistral, Gladia, Brevo, SuperPDP, Bridge, Stripe, hébergeur.

- **Documentation à jour, pas la mémoire.** Avant d'écrire ou de modifier du code qui appelle un fournisseur, consulter sa documentation officielle. Ne jamais se fier à sa mémoire pour un nom de modèle, un paramètre, un tarif ou une limite. Même règle pour les textes de la CNIL et le calendrier de la facture électronique.
- **Un seul point d'entrée par fournisseur.** Tous les appels à un fournisseur passent par un unique module. Le reste du code ne connaît pas le fournisseur.
- **Tests sans appel réel.** Les tests automatiques utilisent des réponses simulées.
- Si la documentation contredit une décision du journal, s'arrêter et le signaler.

### Questions produit
Vaut-il la peine de construire ceci ? À quel prix ? : `prepkit-product` (validation, PRD) ou `lean-pm-skills` (pricing-packaging, experiment-design, go-to-market-planning). Leurs conclusions sont des propositions : elles ne modifient ni le périmètre V1 ni une décision du journal sans accord explicite.

### Modèles
Fable pour la conception, les plans et la relecture finale ; Opus pour le code ; Sonnet pour les petites relectures. Indiquer le modèle à chaque agent lancé. *(Noms à mettre à jour à chaque nouvelle génération de modèles.)*

### Commandes
- `pnpm dev` — lancer le monorepo
- `pnpm test` — Vitest
- `pnpm typecheck` — TypeScript strict
- `pnpm db:migrate` — appliquer les migrations Drizzle

### S'arrêter et demander avant de
- sortir du périmètre V1,
- ajouter une dépendance ou un service externe,
- modifier une migration déjà appliquée,
- toucher à la numérotation des factures, aux politiques RLS ou à la matrice d'autonomie de l'IA,
- prendre une décision d'architecture qui ne figure pas dans `DECISIONS.md`.

### Parler au dirigeant du projet
Expliquer en langage simple, sans jargon. Annoncer d'abord le résultat, puis ce qui reste à décider.

---

## 9. Décisions d'architecture

Toutes les décisions tranchées sont dans `.claude/memory/DECISIONS.md` (ADR-001 à ADR-017). **Ce fichier fait foi** : en cas d'écart avec le présent document, c'est lui qui a raison, et l'écart est à signaler.

- Ne jamais proposer de remplacer ou de refactorer un choix qui y figure sans demande explicite.
- Une nouvelle décision s'y ajoute sous un nouveau numéro, avec sa date et sa raison. On ne réécrit pas une ancienne décision : on la remplace par une nouvelle qui le dit.