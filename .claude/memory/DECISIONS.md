# DECISIONS.md — Journal des Décisions d'Architecture (ADR)

> **Règle pour Claude :** Ce fichier consigne les décisions tranchées et non négociables du projet TIMBAK. Ne jamais proposer de refactorer ou de remplacer un choix listé ici sans demande explicite du fondateur.

---

## 1. Architecture & Stack Technique

### ADR-001 : Réécriture en Monorepo 100 % TypeScript Strict
- **Date :** 2026-12-12
- **Décision :** Monorepo `pnpm workspaces` (`apps/desktop`, `apps/mobile`, `apps/api`, `packages/shared`, `packages/db`) en TypeScript strict. Tous les schémas **Zod** et DTOs partagés vivent dans `packages/shared`.
- **Raison :** Maximiser la fiabilité de la génération de code par Claude via le typage statique de bout en bout.

### ADR-002 : Applications Hybrides (Tauri v2 + Capacitor)
- **Date :** 2026-12-12
- **Décision :** Desktop via **Tauri v2** (installeur léger, auto-updater, **zéro logique métier en Rust**) et Mobile « Mode Terrain » via **Capacitor**. Interface 100 % partagée en React + Tailwind CSS + shadcn/ui. Stockage hors-ligne en **SQLite local** (plugins officiels).
- **Raison :** Évite de maintenir deux bases UI (contrairement à Expo/React Native) tout en offrant une installation simple pour des néophytes.

### ADR-003 : Backend & Infrastructure VPS Europe
- **Date :** 2026-12-12
- **Décision :** **Node.js 22 LTS** + **Fastify** + **Zod** + **BullMQ (Redis)** + **PostgreSQL 16** (Drizzle ORM), hébergés sur VPS Europe (Hetzner ou Scaleway) orchestré via **Coolify**.
- **Raison :** Coût fixe maîtrisé (~40–80 €/mois pour 460 clients TPE), souveraineté des données UE et contrôle total sur PostgreSQL.

### ADR-004 : Liste fermée des sous-traitants (Souveraineté UE)
- **Date :** 2026-12-12
- **Décision :**
  - **Données métier (UE uniquement) :** Mistral AI (LLM & Vision/OCR), Gladia (STT voix), Brevo (emails), SuperPDP (Factur-X / PA), Bridge (agrégation bancaire DSP2 en V2).
  - **Abonnement SaaS dirigeant (US, zéro donnée client final) :** Stripe Billing.
- **Raison :** Garantir la conformité RGPD sur les vocaux salariés, photos clients et pièces comptables.

---

## 2. Fiscalité, Facturation & Hors-ligne

### ADR-005 : Périmètre Fiscal V1 & Table `tax_rates` Versionnée
- **Date :** 2026-12-12
- **Décision :**
  - **Micro-entreprises :** URSSAF sur CA, livre des recettes, suivi des seuils TVA.
  - **TPE (1 à 10 salariés) :** Facturation, stock, planning, **dossiers administratifs**, **signature dirigeant**, remontées terrain. *Hors périmètre V1 : paie, DSN, bilan.*
  - **Taux fiscaux :** Jamais déduits de l'API INSEE (qui ne fournit que l'identité et le code NAF). Stockés en **points de base entiers** (`850` = 8,50 %, `2000` = 20,00 %) dans `tax_rates`, versionnés par `territory` (`FR_METRO`, `REUNION`, `GUADELOUPE`, `MARTINIQUE`, `GUYANE`, `MAYOTTE`), `activity_type` et `effective_from`, et confirmés par le dirigeant à l'onboarding.

### ADR-006 : Arrondi de la TVA (Norme EN 16931 / Factur-X)
- **Date :** 2026-12-12
- **Décision :** Tous les montants sont stockés en **centimes entiers** (`integer`). La TVA est calculée et arrondie **sur la somme des montants HT par taux de TVA** (règle du demi-entier supérieur, *round half up*), et non ligne par ligne.
- **Raison :** Conformité stricte BOFiP et EN 16931 / Factur-X (évite les rejets de 1–2 centimes par les Plateformes Agréées).

### ADR-007 : Immutabilité des Factures & Numérotation Serveur Uniquement
- **Date :** 2026-12-12
- **Décision :**
  - Trigger PostgreSQL interdisant `UPDATE` et `DELETE` sur toute facture `ISSUED` (correction par **avoir** uniquement) + `audit_logs` en *append-only*.
  - Hors-ligne, l'application crée uniquement des brouillons locaux (`local_draft_id`). Le numéro séquentiel sans trou est attribué **exclusivement par le serveur** via `SELECT ... FOR UPDATE` à l'émission.

### ADR-008 : Stratégie Hybride de Résolution des Conflits Hors-ligne
- **Date :** 2026-12-12
- **Décision :**
  1. **Remontées terrain (photos, vocaux, notes de mission) :** *Append-only* avec UUID généré côté client (zéro conflit possible).
  2. **Brouillons (devis, factures non émises, fiches clients) :** *Last-Write-Wins (LWW)* basé sur `updated_at`.
  3. **Factures émises & numérotation :** Serveur uniquement (en ligne).
- **Raison :** Évite la complexité d'un moteur CRDT tout en garantissant l'intégrité des remontées multi-salariés.

---

## 3. Sécurité, Cœur IA & Coûts

### ADR-009 : Isolation Multi-Tenant & RBAC Côté Serveur
- **Date :** 2026-12-12
- **Décision :** **PostgreSQL Row Level Security (RLS)** activé sur toutes les tables métier via `organization_id` + couche d'accès `withOrgContext(orgId)` + test d'intégration d'isolation obligatoire par module. Pour le rôle `FIELD` (salarié terrain), filtrage serveur strict via `FieldMissionDTO` (aucun champ financier ni signature dirigeant sérialisés).

### ADR-010 : Cœur IA Borné, Anti-Prompt Injection & Délai d'Annulation (5 s)
- **Date :** 2026-12-12
- **Décision :**
  - Tout contenu externe (email, PDF, vocal, photo) est encapsulé dans `<untrusted_data>` comme donnée pure.
  - Aucune action externe directe : passage obligatoire par `pending_actions` (`PENDING_APPROVAL`). En V1 : **1 clic d'approbation par envoi** (pas de série automatique).
  - `POST /actions/:id/approve` planifie un job BullMQ avec `delay: 5000` ; `POST /actions/:id/cancel` annule le job avant exécution réelle (bandeau `[Annuler]` de 5 s).

### ADR-011 : Plafond Mensuel IA par Organisation (en Euros)
- **Date :** 2026-12-12
- **Décision :** Suivi d'un budget mensuel estimé en **centimes d'euros** (unifiant LLM, Vision et STT Gladia) en plus de `max_steps: 4` par exécution :
  - **Micro-entreprise (solo) :** `300` centimes (3,00 € HT / mois) de coût API brut.
  - **TPE avec équipe :** `300 + (100 * nombre_salariés_actifs)` centimes / mois.
  - **Dégradation douce :** Alerte admin à 80 % ; à 100 %, désactivation des briefings proactifs auto **sans jamais bloquer** la facturation, le planning ou les remontées terrain.

---

## 4. Exploitation, Sauvegardes, Produit & RGPD

### ADR-012 : Sauvegardes PostgreSQL & Tests de Restauration
- **Date :** 2026-12-12
- **Décision :**
  - `pg_dump` quotidien chiffré vers stockage S3 UE (rétention 30 jours).
  - **Test mensuel automatisé (le 1er du mois) :** restauration dans un conteneur PostgreSQL éphémère, vérification du comptage des tables critiques (`invoices`, `organizations`, `audit_logs`), destruction du conteneur et alerte OK/KO.
  - **Test manuel trimestriel :** restauration complète sur staging selon `docs/ops-backup.md`.

### ADR-013 : Conservation des Médias & Procédure d'Effacement RGPD
- **Date :** 2026-12-12
- **Décision :**
  - **Factures, avoirs, livre des recettes :** conservés **10 ans** (Code de commerce, art. L123-22). Intouchables face à une demande d'effacement (RGPD art. 17.3.b).
  - **Vocaux bruts des salariés (audio) :** supprimés automatiquement de S3 **90 jours** après transcription (seule la transcription texte structurée est conservée).
  - **Photos preuves & dossiers administratifs :** supprimés automatiquement **3 ans** après clôture de la mission (après notification au dirigeant).
  - **Demande d'effacement RGPD (client) :** anonymisation des colonnes CRM dans `clients` (`Client anonymisé #ID`, suppression email/téléphone/notes) sans altérer les pièces comptables archivées.

### ADR-014 : Module Générique « Dossiers administratifs » (Zéro Biais Métier)
- **Date :** 2026-12-12
- **Décision :** Le module de collecte de pièces clients s'appelle **« Dossiers administratifs »** (et jamais « Dossiers primes »). Il repose sur un moteur générique de checklists dynamiques adaptées à la prestation (contrats signés, cahiers des charges, pièces d'identité/justificatifs, attestations, déclarations ou dossiers d'aides), un lien de dépôt sécurisé sans compte, un contrôle qualité Mistral Vision et un export ZIP normé.
- **Raison :** Éviter tout biais sectoriel et couvrir l'ensemble des démarches administratives courantes des indépendants, artisans et TPE.

### ADR-015 : Réglages Obligatoires des Sous-traitants UE (Zéro Entraînement)
- **Date :** 2026-12-12
- **Décision :** Tout sous-traitant de données métier (Mistral AI, Gladia, Brevo, SuperPDP) doit être configuré avec :
  1. Hébergement et traitement **strictement en Union Européenne** (endpoints UE).
  2. **Opt-out explicite** de l'entraînement des modèles IA sur les données clients (Mistral AI & Gladia).
  3. **Un seul module isolé** par fournisseur dans `apps/api/src/providers/` avec réponses simulées (*mocks*) dans Vitest.
- **Raison :** Conformité RGPD stricte et découplage technique total vis-à-vis des fournisseurs.

### ADR-016 : Signature du Dirigeant & Tampon d'Entreprise (Zéro Fournisseur Tiers)
- **Date :** 2026-12-12
- **Décision :**
  - **Capture unique :** le dirigeant (`ADMIN`) enregistre sa signature manuscrite (au doigt sur Mobile, à la souris/trackpad sur Desktop, ou par photo sur feuille blanche avec nettoyage du fond). TIMBAK génère en parallèle un **tampon d'entreprise** automatique (raison sociale, adresse, SIRET).
  - **Double usage :** apposition automatique en 1 clic sur les PDF générés par TIMBAK (devis, bons de commande, contrats, attestations) et pose libre par clic sur tout **PDF externe importé** (contrats fournisseurs, formulaires administratifs, conventions).
  - **Sécurité & Niveau 3 :** accès strictement réservé au rôle `ADMIN` (isolé par RLS, jamais exposé à `FIELD`). **Interdit à l'IA** : seul le clic explicite du dirigeant déclenche l'incrustation.
  - **Valeur probante & coût nul :** incrustation PDF par code TypeScript déterministe côté serveur (0 € de coût API, aucun sous-traitant tiers), avec trace dans `audit_logs` (*append-only*) consignant l'utilisateur, l'horodatage exact et l'empreinte `SHA-256` du PDF signé (signature électronique simple, Code civil art. 1367).
- **Raison :** Supprimer la boucle « imprimer → signer → scanner → renvoyer » sans alourdir la stack ni les coûts variables.

### ADR-017 : Module « Analyse d'activité & Rentabilité » (Pilotage de Gestion V1)
- **Date :** 2026-12-13
- **Décision :**
  - **Positionnement :** Pilotage analytique de gestion (rentabilité par client et par type de mission, répartition des frais saisis, taux de transformation des devis, évolution mensuelle). Jamais présenté comme un bilan comptable officiel ni un conseil fiscal réglementé.
  - **Calculs 100 % déterministes :** Tous les indicateurs sont calculés en centimes entiers dans `packages/shared/src/analytics/` (testés sous Vitest). Mistral AI n'effectue aucun calcul : il reçoit uniquement les résultats agrégés + le contexte dynamique de l'organisation (`legal_form`, `naf_code`, `has_accountant`) pour produire au maximum 3 constats calmes en sortie structurée Zod.
  - **Sécurité & Export :** Réservé exclusivement au rôle `ADMIN` (isolé par RLS). Export PDF/CSV prêt à transmettre à l'expert-comptable si `has_accountant = true`.
- **Raison :** Offrir au dirigeant une lecture immédiate de sa rentabilité sans jargon comptable, tout en respectant la frontière légale de l'expertise comptable et la règle « zéro calcul IA ».
### ADR-018 : Écrans partagés dans un paquet dédié `packages/ui`
- **Date :** 2026-12-13
- **Décision :** Les écrans React communs au Desktop et au Mobile vivent dans un 6e paquet du monorepo, `packages/ui` (`@timbak/ui`). `apps/desktop` (Tauri v2) et `apps/mobile` (Capacitor) ne sont que des emballages qui affichent ces écrans. Complète ADR-001 (liste des paquets) et ADR-002 (interface 100 % partagée). La feuille de styles reste dans `packages/shared/styles/timbak.css`, comme le prévoit la charte graphique.
- **Raison :** Aucune application ne dépend de l'autre et chaque écran n'existe qu'à un seul endroit. Choix validé par Nicolas le 2026-12-13.

### ADR-019 : Connexion, sessions et rôles PostgreSQL (T0.2)
- **Date :** 2026-12-13
- **Décision :**
  - **Dirigeant (`ADMIN`) :** connexion par email + code à 6 chiffres envoyé par email (Brevo), valable 10 minutes, 5 essais, usage unique, 3 envois maximum par quart d'heure et 10 par 24 heures ; 20 demandes et 20 vérifications par quart d'heure et par adresse réseau. Le code part après la réponse (le délai ne trahit pas l'existence d'un compte) ; une nouvelle inscription avec un email existant envoie un code sans rien modifier. Pas de mot de passe. Pas de lien magique (il s'ouvrirait dans le navigateur, pas dans l'application).
  - **Salarié (`FIELD`) :** ni email ni mot de passe. Le dirigeant génère un code d'accès de 8 caractères (alphabet sans ambiguïté), valable 24 heures, à usage unique ; il peut couper l'accès à tout moment (toutes les sessions tombent).
  - **Sessions :** jeton opaque aléatoire (32 octets) envoyé dans `Authorization: Bearer`, seule son empreinte SHA-256 est stockée ; 90 jours, prolongés à l'usage ; révocables immédiatement. Pas de JWT. Codes stockés en HMAC-SHA256 avec `AUTH_SECRET`. Code maison sur `node:crypto`, aucune bibliothèque d'authentification.
  - **Une personne = une entreprise** en V1.
  - **Rôles PostgreSQL :** propriétaire (migrations), `timbak_app` (API, ni administrateur ni exempté de RLS), `timbak_auth` (sans connexion, propriétaire des seules fonctions `auth_private.*` qui opèrent avant que l'entreprise soit connue, avec ses propres politiques RLS explicites). RLS activée **et forcée** sur toutes les tables, fermée par défaut si aucune entreprise n'est déclarée. Clés étrangères composées `(organization_id, user_id)` : une ligne ne peut viser qu'un utilisateur de la même entreprise. Migrations exécutées par un administrateur PostgreSQL.
  - **Refus par défaut dans l'API :** toute route déclare `public` ou `auth` + rôles, sinon le serveur ne démarre pas. Les erreurs internes ne renvoient ni requête ni paramètre. Mode développement (codes affichés dans le terminal) seulement sur demande explicite `EMAIL_MODE=console`.
  - **Compromis accepté (V1) :** connaissant l'email d'un dirigeant, un tiers peut épuiser son quota de codes (10 par 24 h) et lui faire recevoir jusqu'à 10 emails par jour. Le délai de réponse de l'inscription varie encore de quelques millisecondes selon que le compte existe. À revoir si un abus est constaté.
  - **Reporté :** stockage chiffré du jeton sur l'appareil (T3.1/T4.3), QR code (T3.1), nettoyage des comptes jamais confirmés (T1.2).
- **Raison :** public peu à l'aise avec l'informatique (rien à retenir), salariés souvent sans email professionnel, besoin de couper un accès immédiatement, et isolation garantie par la base même en cas de bug applicatif. Choix validés par Nicolas le 2026-12-13.


### ADR-020 : Table de référence `tax_rates` commune et en lecture seule (T0.3)
- **Date :** 2026-12-13
- **Décision :**
  - `tax_rates` est une **table de référence commune à toutes les entreprises**, sans `organization_id` : elle ne contient que des taux publics, aucune donnée d'entreprise. Exception explicite à la règle 1 de CLAUDE.md, limitée par le test de garde RLS à une liste fermée de tables de référence.
  - **Lecture seule pour l'API :** `timbak_app` n'a que `SELECT` ; RLS activée et forcée avec une seule politique de lecture. **Ajout seulement :** un déclencheur refuse `UPDATE`, `DELETE` et `TRUNCATE`, même au propriétaire. Une erreur ou un changement de loi se traite par une nouvelle ligne datée, dans une nouvelle migration (et dans `packages/shared/src/tax-rates/`).
  - **Versionnement :** colonnes `tax` (`TVA`, `URSSAF_MICRO`, `CFP_MICRO`, `VL_MICRO`), `territory`, `activity_type`, `period`, `effective_from` (complète ADR-005). Taux en vigueur à une date = ligne la plus récente dont `effective_from` ne dépasse pas cette date ; `rate_bp` vide = le taux ne s'applique plus. Jamais de valeur par défaut.
  - **Outre-mer :** `period` (`DOM_P1`, `DOM_P2`, `DOM_P3`) porte les taux réduits du micro-entrepreneur selon son ancienneté (règle URSSAF, hors Mayotte), calculée par `urssafPeriod` dans `packages/shared`.
  - **Traçabilité :** chaque ligne porte sa source officielle (`source_url`) et sa date de vérification (`verified_on`). Taux 2026 vérifiés le 2026-12-13 et validés par Nicolas.
  - **Confirmation par le dirigeant :** dans une table propre à chaque entreprise, cloisonnée par RLS (T1.1).
  - **Mise à jour annuelle :** les taux sont revérifiés sur les sources officielles avant chaque 1er janvier ; chaque taux servi porte sa date de vérification pour que l'écran l'affiche.
  - **Limite connue, à trancher avant T2.3 :** une ligne ajoutée plus tard avec une date d'effet passée changerait les recalculs antérieurs. Un document émis ne doit donc pas dépendre d'une relecture de la table (choix à faire par Nicolas).
- **Raison :** les taux sont la loi, identiques pour tous ; une seule mise à jour, aucun écart possible entre entreprises, et un ancien calcul reste reproductible. Choix validés par Nicolas le 2026-12-13.

### ADR-021 : Inscription du dirigeant, identité de l'entreprise et confirmation des taux (T1.1)
- **Date :** 2026-12-13
- **Décision :**
  - **Identité dans `organizations` :** raison sociale, adresse, forme juridique, SIRET, code d'activité et sa nomenclature, origine (`SIRENE` ou `MANUAL`) et date de confirmation. Le SIRET **n'est pas unique** (une même entreprise peut ouvrir un second compte ; aucune fuite sur l'existence d'un compte). Saisie manuelle : nom, adresse et forme juridique obligatoires ; SIRET et code d'activité facultatifs.
  - **Annuaire officiel :** API Sirene 3.11 derrière un module unique (`apps/api/src/providers/sirene.ts`), clé dans `SIRENE_API_KEY`, en-tête `X-INSEE-Api-Key-Integration`, redirections refusées, délai de 5 s, 10 recherches par quart d'heure et par entreprise. Seuls nom, adresse, forme juridique, code d'activité, état et date de création de l'entreprise sont lus (règle 5). Toute panne, réponse inattendue, fiche masquée ou limite atteinte ouvre la **saisie manuelle** : rien ne bloque. Les anomalies sont journalisées par leur code seulement, jamais la clé. Mode `fake` pour le développement, refusé en production.
  - **Pack Métier** (`CHANTIER`, `INTERVENTION`, `COMMANDE`, `DOSSIER`) suggéré d'après le code d'activité, dans la NAF rév. 2 **et** la NAF 2025 (en vigueur au 1er janvier 2027), puis confirmé par le dirigeant.
  - **Territoire et date de début** pré-remplis (code postal, date de création de l'entreprise, acceptée dès 1900), toujours à confirmer. Corse = métropole, avec une mention. Activité antérieure à 2000 : période URSSAF calculée comme au 1er janvier 2000 (la plus ancienne connue).
  - **Taux confirmés en ajout seulement** (`organization_tax_settings`, RLS, déclencheur qui refuse modification et suppression) : chaque confirmation enregistre la liste exacte affichée, recalculée par le serveur. Si la table des taux a changé depuis, l'API répond « taux changés » et l'accueil invite à revérifier. Le dirigeant peut répondre « Je confirmerai plus tard » : rien ne bloque, une carte reste sur l'accueil.
  - **`has_accountant`** obligatoire ; **Mémoire d'entreprise** (`company_memory`, une ligne par entreprise, RLS) écrite par le dirigeant seul, jamais par l'IA ni par un contenu venu de l'extérieur ; elle peut être remise à plus tard.
  - **Toutes ces routes sont réservées à `ADMIN`.** Le salarié ne voit jamais le parcours.
  - **Signature et tampon (étape 2 de T1.1, à livrer séparément) :** stockés en base, RLS entreprise + rôle `ADMIN`, tampon généré à partir de l'identité ; 6e écran du parcours avec « Plus tard ».
  - **Reporté :** import d'un PDF pour la Mémoire (après T1.3).
- **Raison :** un dirigeant peu à l'aise avec l'informatique doit finir son inscription en quelques minutes, même si l'annuaire ne répond pas, sans qu'aucun taux ne soit jamais deviné. Conception et règles validées par Nicolas le 2026-12-13.

### ADR-022 : Moteur d'actions à valider et délai d'annulation de 5 secondes (T1.2)
- **Date :** 2026-12-13
- **Décision :**
  - **La base fait foi, la file ne fait que réveiller.** `pending_actions` (RLS entreprise, lisible par `ADMIN` et par le contexte technique `SYSTEM` seulement ; `FIELD` ne voit rien) porte le statut : `PENDING_APPROVAL` → `APPROVED` → `EXECUTING` → `DONE` ou `FAILED`, ou `REJECTED`. `pending_action_events` garde l'historique en ajout seulement. Aucune suppression.
  - **Contenu figé :** empreinte SHA-256 du contenu (JSON canonique) vérifiée à la validation ; le contenu ne change qu'« à valider », toujours avec son empreinte. Un déclencheur l'impose, même au propriétaire de la base.
  - **Seul le dirigeant valide, verrou dans la base :** une action naît toujours « à valider » ; passer à « validée » ou annuler une validation exige `app.role = ADMIN`, et la validation est enregistrée au nom de l'utilisateur connecté. Le contexte `SYSTEM` (tâches de fond) ne peut pas valider.
  - **[Annuler] ramène l'action à « À valider »** (choix de Nicolas), avec un nouveau jeton à chaque validation.
  - **Envoi :** `POST /actions/:id/approve` planifie un réveil BullMQ à 5 000 ms (`jobId` = jeton de validation, données = identifiants seulement, `attempts: 1`). Le worker (processus séparé, `src/worker.ts`) prend l'action par une mise à jour conditionnelle (même jeton, heure passée) : **au plus un envoi**, jamais de nouvel essai automatique. Si Redis ne répond pas en 1,5 s, la validation est refusée (« envoi indisponible ») et rien n'est enregistré.
  - **Résultat de l'envoi :** `REFUSE` (refusé par le service, rien n'est parti), `ERREUR` (rien n'est parti), `INCERTAIN` (panne réseau, erreur du service ou action bloquée plus de 10 minutes : le message a pu partir ; l'écran dit « Envoi non confirmé : vérifiez avant de renvoyer », jamais « Pas parti »).
  - **Filet de sécurité toutes les 60 s :** replanifie les actions validées dont le réveil a été perdu, marque `INCERTAIN` les envois bloqués. Il passe par deux fonctions `actions_private.*` appartenant au rôle sans connexion `timbak_jobs` (non exempté de RLS, politiques explicites, ne touche qu'au statut).
  - **Premier type d'action réel : l'email via Brevo** (choix de Nicolas), par le module unique `providers/brevo.ts`. Expéditeur affiché = nom de l'entreprise ; réponses vers l'email du dirigeant qui a validé.
  - **Dépendances ajoutées (validées par Nicolas) :** `bullmq` 6.7.14 et `ioredis` 6.1.1 (versions exactes). `REDIS_URL` obligatoire.
  - **Production (T4.3) :** Redis avec persistance AOF et `maxmemory-policy noeviction` (recommandation BullMQ).
  - **Reporté :** aucune route ne crée d'action (l'IA le fera en T1.3 ; script `dev:action` pour les essais) ; nettoyage des comptes jamais confirmés (prévu en T1.2 par ADR-019, non fait).
- **Raison :** rien ne part sans le dirigeant, une annulation de 5 s fiable même si Redis redémarre, et jamais deux envois du même message. Conception, choix et dépendances validés par Nicolas le 2026-12-13.

### ADR-023 : Assistant borné — fournisseurs UE, choix d'outil par format imposé, registre fermé et budget mensuel (T1.3)
- **Date :** 2026-12-13
- **Décision :**
  - **Un seul module par fournisseur, adresse européenne seulement :** `providers/mistral.ts` → `https://api.eu.mistral.ai/v1` (l'adresse par défaut ne garantit aucun lieu de traitement ; prix × 1,1) ; `providers/gladia.ts` → `https://eu.api.gladia.io` (compte et clés propres à la région Europe). Adresses en constantes, jamais réglables. Le reste du code ne voit que deux interfaces neutres (`Llm`, `Transcriber`). Un test interdit les adresses d'API ailleurs.
  - **Modèle :** réglage `MISTRAL_MODEL`, obligatoire avec la clé, refusé s'il n'a pas de tarif, et **vérifié au démarrage** sur l'adresse européenne (`GET /v1/models`) : sinon l'API et le worker refusent de démarrer. Point de départ : Mistral Small 4. Gladia : `solaria-3`, français.
  - **Choix d'outil par sortie structurée uniquement (choix de Nicolas) :** à chaque étape, l'assistant répond dans un format imposé (`response_format` `json_schema` strict) où ne figurent que les outils autorisés pour la tâche, ou la réponse finale. Le serveur revalide tout (Zod). Pas d'« appel de fonctions » du fournisseur.
  - **Registre fermé** (`packages/shared/src/ai/tools.ts`) = la matrice de CLAUDE.md §6 telle quelle (6 outils de niveau 1, 3 de niveau 2), chaque outil « branché » ou « prévu (tranche) ». En T1.3 seul `create_draft_email` est branché. Un outil ne reçoit qu'une capacité (créer une action « à valider ») ; aucun outil n'écrit la Mémoire d'entreprise ; aucun niveau 3 (test sur les noms).
  - **Exécution bornée :** 4 étapes, 1 brouillon par exécution, toute réponse hors format arrête tout sans rien écrire. Chaque tâche déclare ses outils autorisés : un contenu extérieur ne peut déclencher que ce que la tâche prévoit, toujours en brouillon (`source = ia:<tâche>`).
  - **Contenu extérieur** emballé dans `<untrusted_data origin="…">` (normalisation Unicode, caractères invisibles retirés, chevrons et leurs entités neutralisés, 20 000 caractères au plus), toujours dans un message séparé des consignes.
  - **Compteur** : table `ai_usage` (RLS forcée : lecture dirigeant et tâches de fond, écriture tâches de fond seulement, ajout seulement) qui enregistre ce qui est consommé (jetons, secondes d'audio) et la version du tarif ; conversion en centimes à la lecture, arrondie au centime supérieur. Tarifs datés dans le code (millièmes de centime, majoration UE incluse, 1 $ compté 1 €).
  - **Budget (ADR-011) :** mois civil à Paris ; 300 c + 100 c par salarié actif ; carte d'accueil à 80 % et 100 % (masquée par « Compris » sur l'appareil jusqu'au palier suivant). À 100 %, les tâches **facultatives** sont refusées avant l'appel ; les tâches **essentielles** (factures, planning, remontées terrain) ne sont jamais bloquées et restent comptées.
  - **Réglages manuels obligatoires avant mise en ligne** (aucun code ne peut les faire) : couper l'entraînement chez Mistral (Admin › Privacy) et chez Gladia (Settings › Data retention) ; voir `docs/ops-fournisseurs-ia.md`.
  - **Aucune nouvelle dépendance** (`fetch` natif).
- **Raison :** brancher l'IA derrière la seule porte de sortie de T1.2, sans qu'un contenu extérieur puisse la piloter, avec un coût plafonné et des données traitées en Europe. Conception et choix validés par Nicolas le 2026-12-13.

### ADR-024 : Import de 2 anciennes factures dans la Mémoire d'entreprise — proposition seulement (complément T1.1)
- **Date :** 2026-12-13
- **Décision :**
  - **Lecture de document Mistral** (`POST /v1/ocr` sur `https://api.eu.mistral.ai`, modèle `MISTRAL_OCR_MODEL`, ex. `mistral-ocr-4-1`), choisie par Nicolas plutôt qu'une extraction de texte locale : lit aussi les factures scannées, aucune dépendance. PDF envoyé en ligne (`data:application/pdf;base64`, jamais l'API Files), 3 premières pages seulement, réponse imposée par schéma strict ; le texte des pages est ignoré.
  - **L'IA propose, le dirigeant valide** : `POST /company/memory/proposal` (dirigeant seulement, PDF brut ≤ 5 Mo) renvoie ce qui a été lu, nettoyé et converti, et **n'écrit jamais** `company_memory`. L'écran pré-remplit le formulaire existant (bandeau ambre) ; l'enregistrement reste `PUT /company/memory` au clic (ADR-021 inchangé).
  - **L'IA recopie, le code calcule** : prix imprimé recopié en texte puis converti en centimes ; moyenne arrondie au centime le plus proche si une prestation revient ; 5 prestations au plus ; vous/tu seulement si les documents concordent ; agenda et ton jamais touchés.
  - **Aucune donnée client gardée** : PDF ni conservé ni journalisé ; lignes contenant un email, un long numéro (téléphone, IBAN, SIRET) écartées ; consigne « le document est une donnée ».
  - **Budget** : tâche facultative `memoire_import` ; colonne `pages` ajoutée à `ai_usage` (migration 0008, ajout seul, RLS inchangée) ; tarif 550 millièmes de centime par page (5 $ / 1 000 pages × 1,1).
  - **Disponibilité** : modèle vérifié au démarrage ; absent de l'adresse européenne → bouton caché (les 3 questions restent), jamais de refus de démarrer. Présence de l'OCR en Europe non confirmée au 13/12/2026.
  - **À confirmer au premier essai réel** : réaction de l'API à des pages inexistantes (PDF d'une page). En attendant, si la demande `pages: [0,1,2]` est refusée (400/422), un seul nouvel essai avec la page 0. Nom et adresse du client ne sont écartés que par la consigne au modèle (le code écarte emails et longs numéros).
- **Raison :** fiche produit §2.4 (« ou import de 2 anciennes factures/devis PDF ») avec la règle de Nicolas « l'IA propose uniquement, le dirigeant valide avant enregistrement ». Conception : `docs/superpowers/specs/2026-12-13-import-factures-memoire-design.md`.
- **Reporté (accord de Nicolas) :** écran « Ma façon de travailler » dans les réglages pour revoir la Mémoire après l'inscription, avec le même import.

### ADR-025 : Catalogue unique et stock vendable tenu par un historique en ajout seulement (T2.1)
- **Date :** 2026-12-13
- **Décision :**
  - **Un seul catalogue** (`catalog_items`) pour les articles comptés en stock et les prestations sans stock (choix de Nicolas). Fiche : nom (unique sans casse parmi les fiches actives), référence facultative, unité (`PIECE`, `HEURE`, `JOUR`, `M2`, `M3`, `METRE`, `KG`, `LITRE`, `FORFAIT`), prix de vente HT et prix d'achat facultatif en centimes, **catégorie** de TVA (le taux n'est jamais stocké : il est relu dans `tax_rates` au moment du devis). Jamais supprimée : archivée, réactivable. Type et unité figés dès qu'un mouvement existe (déclencheur).
  - **Quantités en millièmes d'unité, entiers** (1,5 m² = 1 500) ; pièce et forfait : nombres entiers seulement.
  - **Historique `stock_movements` en ajout seulement** (déclencheur actif même en réplication) : réception, recompte, réservation, libération, sortie réservée, sortie directe. Signes contrôlés par la base, même table que `deltaSignsValid` de `@timbak/shared`. La règle de chaque mouvement (dont l'écart d'un recompte) est calculée par `movementDeltas` dans `@timbak/shared`, sur le solde lu sous verrou de la fiche (`SELECT … FOR UPDATE`).
  - **Soldes `stock_levels`** écrits uniquement par un déclencheur d'ajout appartenant au rôle sans connexion `timbak_stock` (non exempté de RLS) ; l'API n'a que la lecture. Réservé jamais négatif (contrôle). Stock physique négatif permis (« Stock à vérifier ») : une erreur de comptage ne bloque jamais une facture.
  - **Stock vendable = en stock − réservé** (`sellable`). **Réserver au-delà du stock est permis** et affiché en ambre « À commander : N » (choix de Nicolas) ; une libération ou une sortie réservée supérieure au réservé est toujours refusée.
  - **Accès :** RLS forcée sur les 3 tables, bonne entreprise **et** rôle `ADMIN` ou `SYSTEM`. Le salarié n'a aucun accès en T2.1 (403 sur les routes, 0 ligne en base) ; un schéma de sortie sans prix viendra avec le Mode Terrain.
  - **Réservation et sortie** prêtes côté serveur (`reserveStock`, `releaseStock`, `issueStock`), sans route : T2.2 et T2.3 les brancheront.
  - **Assistant :** `get_sellable_stock` (niveau 1) branché, lecture seule, sans aucun prix ; aucune tâche ne l'autorise encore. Matrice inchangée.
  - **Écrans :** « Mon catalogue » depuis l'accueil ; réception et recompte passent par le bandeau [Annuler] de 5 s (délai tenu par l'écran : rien n'est enregistré avant) ; catalogue vide → « Reprendre mes prestations » de la Mémoire, recopie sans IA, au clic.
  - **Aucune dépendance, aucun service externe.** Migration `0009_catalog.sql`.
- **Raison :** fiche produit §3.B (stock vendable, feu orange) et CLAUDE.md §4 ; une trace complète de chaque chiffre de stock, sans calcul hors de `packages/shared`. Conception : `docs/superpowers/specs/2026-12-13-T2.1-catalogue-stock-design.md`, validée par Nicolas le 2026-12-13.

### ADR-026 : Devis signés et tamponnés par le serveur, accord du client noté par le dirigeant (T2.2, étape 1)
- **Date :** 2026-12-13
- **Décision :**
  - **T2.2 en 2 étapes (choix de Nicolas).** Étape 1 : clients, devis, signature + tampon, PDF, accord, refus, annulation, correction, réservation du stock. Étape 2 : envoi par email et dictée. Les brouillons hors-ligne (SQLite) passent en T3.2.
  - **Tables (migration `0010_quotes.sql`)** : `clients`, `quote_settings`, `quotes`, `quote_lines`, `quote_vat_totals`, `quote_counters`, `quote_documents`, `audit_logs`. RLS forcée sur les 8 : bonne entreprise **et** rôle `ADMIN` ou `SYSTEM` ; le salarié n'a aucun accès (403, 0 ligne). Clés étrangères composées (entreprise, id).
  - **Signature = niveau 3** : seulement `POST /quotes/:id/sign` par le dirigeant connecté. En une transaction : verrou du devis, blocages (signature, taux confirmés, TVA disponible, client, au moins une ligne, identité de l'entreprise), totaux par `quoteTotals` (`@timbak/shared`, TVA arrondie par taux, ADR-006), numéro **D-AAAA-NNNN** sans trou par entreprise et par année de Paris (compteur verrouillé, incrémenté dans la même transaction), copies figées de l'entreprise et du client, taux figés sur les lignes, PDF fabriqué, empreinte SHA-256 des octets stockés notée dans `quote_documents` et `audit_logs` (ADR-016). La base refuse le passage à « Signé » hors d'un contexte `ADMIN` et au nom d'un autre utilisateur.
  - **On signe ce qu'on a vu** : l'écran envoie la version (`updatedAt`) et le total TTC de l'aperçu ; s'ils ont changé, la signature est refusée (`DEVIS_CHANGE`) et rien n'est signé.
  - **« Taux changés depuis la confirmation » n'est pas un blocage** (écart avec la conception §4, *choix de Nicolas le 2026-12-14*) : la TVA du devis vient toujours de la table officielle du jour, et le garde-fou ci-dessus refuse tout total différent de l'aperçu. Bloquer gênerait pour un taux de cotisation sans rapport avec le devis.
  - **Devis signé immuable** (déclencheurs `ENABLE ALWAYS`, même pour le propriétaire) : seules les transitions Signé → Accepté / Refusé / Remplacé et Accepté → Annulé. PDF, journal et totaux par taux en ajout seulement. « Corriger » = copie en brouillon, l'ancien devient « Remplacé » ; cette copie ne se supprime pas.
  - **PDF** : module unique `apps/api/src/pdf/quote-pdf.ts`, bibliothèque `@cantoo/pdf-lib` 2.11.1 (seule nouvelle dépendance, choix de Nicolas). Police **Helvetica** (normal et gras, polices standard, rien d'incorporé) ; tampon tracé à partir de la même mise en page que l'aperçu écran (`stampLayout`). PDF reproductible (date = date de signature). Caractères hors police remplacés par « ? ». Textes longs coupés en lignes, jamais tronqués.
  - **Accord du client noté par le dirigeant en 1 clic (choix de Nicolas)**, après 5 s de bandeau [Annuler] (rien n'est enregistré avant, comme ADR-025). Réservation de chaque article dans l'ordre croissant des identifiants (même ordre que PostgreSQL : pas d'interblocage) ; au-delà du stock permis, affiché en ambre « À commander » (ADR-025) ; prestations ignorées. Accord idempotent. Devis expiré : accepté après confirmation à l'écran. Annulation d'un devis accepté : la réservation est rendue d'après l'historique du stock.
  - **Saisie** : quantités en millièmes et prix en centimes, entiers (l'écran lit le texte tapé) ; mêmes caractères refusés par l'écran et par la base (tabulation changée en espace). Abandon d'un brouillon par `POST /quotes/:id/discard`.
  - **Écrans** : « Mes devis » (accueil), brouillon à enregistrement automatique (dernier enregistrement gagnant, ADR-008), aperçu avec blocages et liens, devis signé, réglages (validité, conditions de paiement, acompte, « Devis gratuit », assurance professionnelle). Pas de téléchargement du PDF en vue mobile à l'étape 1.
- **Raison :** fiche produit (devis, signature 1 clic) et CLAUDE.md §4 et §6 ; conception `docs/superpowers/specs/2026-12-13-T2.2-devis-design.md` validée par Nicolas le 2026-12-13 avec ses 3 choix.

### ADR-027 : Envoi du devis par email (action à valider) et dictée qui crée un brouillon (T2.2, étape 2)
- **Date :** 2026-12-14
- **Décision :**
  - **Nouveau type d'action `QUOTE_EMAIL`** dans le moteur d'ADR-022 (migration `0011_quote_email.sql`, ajout de valeurs d'énumération seulement ; nouvelle valeur `QUOTE_EMAILED` au journal d'audit). Contenu figé : devis, numéro, empreinte SHA-256 du PDF, total TTC, destinataire, objet, texte. Seul un devis **Signé** ou **Accepté** s'envoie, une seule action en cours par devis (`ENVOI_EN_COURS`).
  - **Le PDF n'est jamais dans l'action** : l'exécuteur relit le PDF stocké, recalcule son empreinte et **refuse l'envoi** si le numéro ou l'empreinte diffèrent. Envoi réussi → ligne `QUOTE_EMAILED` dans `audit_logs` (qui a validé, empreinte). Pièce jointe Brevo `attachment` en base64 (20 Mo maximum par email, documentation vérifiée le 2026-12-14), toujours par le module unique `providers/brevo.ts`.
  - **Modèle d'email fixe, sans IA** (`defaultQuoteEmail` dans `@timbak/shared`) : objet « Devis N — Entreprise », texte avec numéro, montant TTC et date de validité calculés par le code. Le dirigeant peut tout ajuster avant d'envoyer ; l'écran montre destinataire, objet, texte, pièce jointe et montant exacts. Nouvelle adresse : enregistrable sur la fiche client par une case à cocher.
  - **Parcours** : « Envoyer au client » (bouton principal du devis signé) → préparation par le dirigeant (`POST /quotes/:id/email`, source `dirigeant`) → validation → bandeau [Annuler] de 5 s. **[Annuler] écarte l'action** (annulation puis refus) et rouvre le formulaire rempli à l'identique. « Ajuster » et « Préparer à nouveau » ne s'appliquent pas à `QUOTE_EMAIL` (refusé par le serveur).
  - **Dictée = brouillon direct (choix de Nicolas, 2026-12-14)** : `POST /quotes/dictation` (texte, 2 000 caractères max) ou `POST /quotes/dictation/audio` (corps audio brut, 5 minutes max, durée annoncée par l'en-tête `x-audio-seconds`, autorisé par CORS). Voix → Gladia → tâche `devis_dictee` (Mistral, sortie structurée, **aucun outil**) ; la transcription passe dans `<untrusted_data>` ; le contexte de confiance ne contient que **le catalogue sans aucun prix** (identifiant, nom, unité) ; la liste des clients n'est pas envoyée, le code rapproche le nom entendu. La réponse du modèle ne contient ni prix ni total.
  - **Le code construit le brouillon** (`buildDraftFromDictation`, `@timbak/shared`) : article reconnu → nom, unité, prix et TVA du catalogue ; ligne non trouvée → prix 0, affichée en ambre « 0 € — à vérifier » ; client choisi seulement s'il est le seul actif à porter ce nom. Le brouillon s'ouvre avec un bandeau ambre et « Ce que Timbak a entendu ». Rien n'est signé ni envoyé : la dictée n'est pas une action de niveau 2, elle écrit seulement un brouillon interne.
  - **Budget** (ADR-011) : la dictée est une tâche facultative, refusée à 100 % du plafond (`DICTEE_EN_PAUSE`), l'écran propose alors « Nouveau devis à la main ». `prepare_quote_draft` reste prévu pour les propositions à l'initiative de l'assistant (briefing, T4.2).
  - **Après la revue indépendante** : l'envoi part seulement si le devis est encore Signé ou Accepté au moment de l'envoi (un devis refusé, annulé ou remplacé pendant les 5 s ne part pas) ; un ancien envoi jamais validé est écarté par le suivant (seul un envoi validé bloque) ; le nom du destinataire est lu sur la fiche client (coupé à 100 caractères), jamais pris dans la demande ; une dictée sans rien de facturable ne crée aucun brouillon ; la session est vérifiée avant de lire le corps de la requête (`onRequest`), pour toutes les routes.
  - **Assumé** : l'adresse cochée « Enregistrer sur la fiche » est enregistrée dès la préparation, même si l'envoi est ensuite annulé ; si l'écriture au journal échoue après un envoi réussi, l'action passe « non confirmée » (prudent) ; le destinataire est dans l'action, pas dans le journal ; les libellés du catalogue (écrits ou validés par le dirigeant) sont traités comme fiables, le risque est borné (aucun outil, prix posés par le code).
  - **Écart avec le plan** : l'audio part en corps brut plutôt qu'en `multipart`, pour n'ajouter aucune dépendance. **Aucune dépendance, aucun nouveau service externe.**
- **Raison :** fiche produit (devis à la voix, envoi en 1 clic) et CLAUDE.md §6 (niveau 2, contenu venu de l'extérieur, le LLM ne calcule jamais). Conception `docs/superpowers/specs/2026-12-14-T2.2-etape2-design.md` validée par Nicolas le 2026-12-14 avec son choix « brouillon direct ».

### ADR-028 : Facturation immuable, avoirs, paiements notés et dates à l'heure du territoire (T2.3, étape 1)
- **Date :** 2026-12-14
- **Décision :**
  - **Tables** (migration `0012_invoices.sql`) : factures et avoirs, lignes, totaux par taux, compteurs par série et par année, PDF, réglages des factures, paiements ; RLS forcée entreprise + `ADMIN`/`SYSTEM`. Une facture ou un avoir **émis est immuable même pour le propriétaire** (déclencheurs `ENABLE ALWAYS`), jamais supprimé ; un brouillon se modifie (dernier enregistrement gagnant, ADR-008) et se supprime, sans numéro.
  - **Numérotation** : séries **F-AAAA-NNNN** (factures) et **A-AAAA-NNNN** (avoirs), remises à 1 chaque année, attribuées par le serveur dans la transaction d'émission, sans trou. Ordre des verrous : facture → devis → compteur → articles. **Numéro de départ** de la série F réglable **une seule fois**, avant la première facture de l'année dans Timbak (choix de Nicolas).
  - **Émission** (bouton du dirigeant, puis bandeau [Annuler] de 5 s, rien n'est enregistré avant) : taux relus à la **date des travaux** dans la table versionnée (ADR-020, écart avec le devis signalé en ambre), totaux par taux (ADR-006), copies figées de l'entreprise et du client, PDF Helvetica sans signature ni tampon, empreinte SHA-256, ligne `INVOICE_ISSUED` au journal, **sortie de stock** ; une facture faite depuis un devis consomme sa réservation (source « devis »). Émission refusée tant qu'il manque une mention obligatoire : client incomplet, **numéro SIRET du vendeur** (ajouté après la revue, avec le lien « Compléter mon entreprise »), numéro de TVA confirmé (entreprise qui facture la TVA), capital d'une société, taux non confirmés.
  - **Avoirs** (niveau 3, jamais par l'assistant) : total, ou partiel par lignes et quantités (choix de Nicolas), plafonnés au reste non crédité par taux ; retour en stock au choix. **« Corriger cette facture »** = avoir du reste + copie du reste en brouillon ; le paiement reçu est reporté sur la copie quand elle est émise.
  - **Paiements notés à la main** (« Le client a payé » : date, moyen, montant), annulables par une écriture de correction (rien n'est effacé). États « À payer », « En retard » (ambre, jamais rouge), « Payée », « Trop payé ».
  - **Envoi par email** : nouveau type d'action **`INVOICE_EMAIL`** (moteur ADR-022, même fonctionnement que `QUOTE_EMAIL` d'ADR-027) : seul un document émis part, le PDF est relu et son empreinte vérifiée juste avant l'envoi, trace `INVOICE_EMAILED`.
  - **Dates à l'heure locale du territoire** de l'entreprise (choix de Nicolas) pour la date d'émission, l'année du numéro, l'échéance et la mention de franchise, **pour les factures et pour les devis**. Ceci **remplace la règle « heure de Paris » d'ADR-026** pour les devis (ADR-026 n'est pas réécrit).
  - **Mention de franchise** : « TVA non applicable, article L. 233-3 du CIBS » pour la métropole à partir du 01/01/2027 (ordonnance n° 2026-671 du 27/07/2026 ; **confirmé par Nicolas le 2026-12-14** : Légifrance, article L. 233-3 du CIBS, LEGIARTI000054524584, version au 01/01/2027 ; BOFiP, rescrit BOI-RES-TVA-000253 mis à jour le 07/10/2026, ACTU-2026-00126, qui confirme la date et la tolérance de l'art. 293 B du CGI jusqu'au 30/06/2028) ; « art. 293 B du CGI » avant et ailleurs. **À revoir avant le 30/06/2028**, fin de la tolérance de l'ancienne mention.
  - **Verrou du stock** : un mouvement de stock verrouille le solde en `FOR NO KEY UPDATE` (et non `FOR UPDATE`), compatible avec les lignes de devis et de facture qui le référencent ; évite un interblocage relevé par la revue (vaut aussi pour les devis de T2.2).
  - **Écrans** : une étape reste affichée « en cours » jusqu'à la réponse du serveur, pas seulement jusqu'à la fin du bandeau (évite un double paiement).
  - **Aucune dépendance, aucun nouveau service externe, aucun appel à SuperPDP** (T2.4).
- **Raison :** CLAUDE.md §4 (numérotation sans trou, immuabilité, avoirs, journal, sortie de stock), mentions vérifiées sur service-public (F31808, F36008, F23208) le 14/12/2026. Conception `docs/superpowers/specs/2026-12-14-T2.3-facturation-design.md` et plan validés par Nicolas le 2026-12-14 avec ses 4 choix ; étape 2 (acompte et solde) à venir.

### ADR-029 : Factures d'acompte et facture de solde (T2.3, étape 2)
- **Date :** 2026-12-14
- **Décision :**
  - **Facture d'acompte** (migration `0013_invoice_deposits.sql`, nouveau type `ACOMPTE`) : seulement depuis un **devis accepté**, **plusieurs acomptes par devis** (choix de Nicolas), jamais plus que le TTC du devis moins les acomptes émis et non annulés, plus aucun après un solde émis. Montant au choix : celui prévu au devis, un pourcentage du TTC, ou un montant saisi. Pas de sortie de stock.
  - **Numérotation** : les acomptes prennent leur numéro dans la **série F**, à la suite des factures (élargissement de la série F validé par Nicolas ; les avoirs restent en série A). Même règles qu'ADR-028 : serveur, transaction, sans trou.
  - **TVA de l'acompte = TVA contenue dans le montant TTC** (exigible à l'encaissement), taux relus à la date de l'acompte. **Écart assumé avec ADR-006** (qui part de la base HT) : l'acompte facturé est exactement le montant imprimé sur le devis. Répartition entre les taux du devis **sur ce qui reste à facturer, taux par taux** ; le dernier acompte qui solde le devis en est le complément exact (ajouté après la revue : sinon le solde était refusé pour un centime d'arrondi dans environ un quart des cas « 30 % + le reste »).
  - **Facture de solde** = travaux (ADR-006) moins, **taux par taux**, base et TVA des acomptes émis et non annulés : acomptes + solde = travaux au centime. Les déductions sont **figées** à l'émission (table `invoice_deposit_deductions`, numéro et date de chaque acompte recopiés), en ajout seulement. Solde refusé si les acomptes dépassent les travaux pour un taux. Le PDF montre les travaux, le tableau « Acomptes déduits » et le « Reste à payer ».
  - **Avoirs** : sur un acompte, **avoir total seulement**, refusé tant qu'un solde encore vivant (lignes non entièrement créditées) le déduit (`ACOMPTE_DEJA_DEDUIT`). Sur un solde, l'avoir ne crédite **jamais plus que le net** du solde ; la part déjà couverte par les acomptes est indiquée, non remboursée. « Corriger » un acompte = avoir total + brouillon d'acompte identique, paiement reporté.
  - **Concurrence** (ajouté après la revue) : l'émission du solde verrouille les acomptes émis du devis ; une déduction est refusée en base si l'acompte a un avoir émis.
  - **État d'un solde** (ajouté après la revue) : « annulée par avoir » seulement si toutes ses lignes sont créditées (quantités) ; un solde à 0 € ou couvert par un avoir plafonné s'affiche « Payée ».
  - **Aucune dépendance, aucun service externe.**
- **Raison :** CGI art. 289 I-1-c (facture d'acompte entre professionnels ; repris au CIBS au 01/01/2027, à revoir en T2.4), CLAUDE.md §3 et §4. Conception `docs/superpowers/specs/2026-12-14-T2.3-etape2-design.md` et plan validés par Nicolas le 2026-12-14 (05:44), avec ses deux cas limites verrouillés par des tests.

### ADR-030 : Mes chiffres du micro-entrepreneur — livre des recettes, déclaration URSSAF notée, seuils (T2.4, étape 1)
- **Date :** 2026-12-14
- **Décision :**
  - **Découpage de T2.4 en 3 étapes** (choix de Nicolas) : 1 = livre des recettes + URSSAF + seuils ; 2 = relevé bancaire, pointage en 1 clic, disponible net ; 3 = SuperPDP. Activité mixte (vente + prestations) gérée dès l'étape 1.
  - **Livre des recettes calculé, jamais stocké** : il se lit à partir des paiements notés (T2.3, annulations en négatif) et d'une nouvelle table `receipt_entries` (migration `0014_micro_ledger.sql`, ajout seulement, RLS forcée, dirigeant seulement) pour les **recettes sans facture** (refusées quand l'entreprise facture la TVA) et les **remboursements** (jamais plus que le net encaissé sur la facture, facture verrouillée). Une correction = écriture d'annulation à la même date. Montant retenu : **encaissé, HT si TVA facturée, TTC en franchise** (part HT au prorata de la facture) ; part vente / prestations au prorata des lignes (pour un acompte : lignes du devis). Un paiement remboursé ne s'annule qu'après annulation du remboursement (ajouté après la revue).
  - **Déclaration URSSAF** : rythme mensuel ou trimestriel et 2e activité confirmés dans « Vos taux » (colonnes `declaration_period`, `second_micro_activity`). Échéances confirmées par Nicolas : fin du mois suivant ; trimestres 30/04, 31/07, 31/10, 31/01. CA à recopier **arrondi à l'euro le plus proche**, montant exact du livre affiché à côté ; cotisations calculées par taux à la date de chaque encaissement (table ADR-020), arrondies sur la somme. Mention du délai de 90 jours la première année. **« J'ai déclaré »** (clic du dirigeant, niveau 3, hors de portée de l'assistant) fige les chiffres **recalculés par le serveur**, une fois par période terminée (table `urssaf_declarations`). Ajouté après la revue : chiffres calculés avec les **réglages en vigueur à la fin de la période** ; une période déclarée dont le livre a changé ensuite est signalée en ambre avec l'écart ; toutes les périodes terminées depuis l'arrivée dans Timbak en micro sont à déclarer, même à zéro ; une déclaration couvre les périodes plus courtes qu'elle contient (rythme changé).
  - **Seuils** (table de référence `tax_thresholds`, lecture seule, source et date de vérification) : franchise de TVA 85 000 / 93 500 € (ventes) et 37 500 / 41 250 € (services), loi 2025-1044, **sans prorata** ; mêmes seuils à La Réunion, en Guadeloupe et en Martinique ; Guyane et Mayotte hors TVA. Plafonds micro 203 100 / 83 600 € (2026-2028), **prorata aux jours** l'année de création. **Activité mixte : double condition, jamais additionnée** (CA global ≤ seuil ventes ET part services ≤ seuil services). Cumul de l'année civile en CA encaissé, avec une note pour les ventes de biens en franchise (seuil légal à la livraison). Seuil majoré franchi = carte rouge désaturé « Vous devez facturer la TVA dès aujourd'hui » ; Timbak ne bascule jamais seul. Dépassement de l'année d'avant rappelé après le 1er janvier (ajouté après la revue). Date de dépassement estimée au rythme des 90 derniers jours.
  - **Écrans** « Mes recettes », « À déclarer », « Mes seuils » (onglets « Mes chiffres »), bandeau [Annuler] de 5 s sur « Ajouter » et « J'ai déclaré », cartes d'accueil (3 au plus). Export du livre en PDF et en tableur (Desktop).
  - **Aucune dépendance, aucun service externe.**
- **Raison :** CLAUDE.md §1 (périmètre micro V1), §3 (centimes, taux versionnés, le LLM ne calcule jamais) et §6 (déclarations URSSAF niveau 3). Règles confirmées par Nicolas le 2026-12-14 (10:56, heure de La Réunion). Sources : CGI art. 293 B (https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000051215135/2025-03-01), service-public F32353 (https://entreprendre.service-public.gouv.fr/vosdroits/F32353), livre des recettes F23266. Conception `docs/superpowers/specs/2026-12-14-T2.4-design.md` et plan validés par Nicolas.
- **Formation professionnelle :** une seule catégorie par dirigeant (selon son activité principale / fonds de formation), appliquée sur tout le chiffre d'affaires, même en activité mixte (confirmé par Nicolas le 2026-12-14).
- **Point laissé ouvert :** la clé unique des déclarations reste le début de période (un changement de rythme ne prend effet qu'au 1er janvier).

### ADR-031 : Ma banque — relevé importé, pointage en 1 clic, disponible net (T2.4, étape 2)
- **Date :** 2026-12-14
- **Décision :**
  - **Pour toutes les entreprises** (choix de Nicolas), écran « Ma banque » réservé au dirigeant : Importer, À pointer, Mon disponible. Le salarié reçoit 403 sur toutes les routes `/bank/*` ; l'assistant n'a aucun outil qui lise ou écrive la banque (test de frontière).
  - **Approche A** (choix de Nicolas) : le relevé est gardé **ligne par ligne, en ajout seulement** (migration `0015_bank.sql` : `bank_accounts`, `bank_imports`, `bank_lines`, `bank_matches` ; RLS forcée, entreprise + `ADMIN`, déclencheurs `ENABLE ALWAYS`). Retirer un import, annuler un pointage = une ligne d'annulation, jamais un effacement. Journal `audit_logs` : `BANK_IMPORTED`, `BANK_IMPORT_WITHDRAWN`, `BANK_MATCHED`, `BANK_UNMATCHED`.
  - **Formats** : CSV (colonnes devinées ou réglées une fois par compte et retenues ; solde lu s'il y est, sinon demandé à l'import ; période = première et dernière date des opérations), OFX (identifiant de la banque), **PDF** via le module de lecture de documents existant (ADR-024, Mistral, adresse UE, sortie structurée stricte, tâche de budget `releve_import`, 10 pages et 5 Mo au plus vérifiés avant tout appel). Le modèle recopie le texte, le code convertit et **contrôle au centime** solde début + entrées − sorties = solde fin ; un PDF qui ne tombe pas juste reste modifiable à l'écran et **n'est jamais importé** (contrôle refait par le serveur). Fichier brut jamais gardé ni journalisé ; numéro de compte réduit aux 4 derniers chiffres. Plus de 5000 opérations : refusé dès l'aperçu.
  - **Doublons** : OFX par identifiant ; CSV et PDF par empreinte date + montant + libellé **comptée** (deux opérations identiques le même jour restent deux) ; entre formats différents, jours intérieurs d'un import d'un autre format ignorés, jours de bord comparés sur date + montant (OFX compris, après la revue).
  - **Pointage en 1 clic**, toujours par le dirigeant (bandeau [Annuler] de 5 s) : entrée d'argent → relier un paiement déjà noté à la main (même montant), sinon noter le paiement sur une facture ouverte (numéro dans le libellé, puis montant égal au reste, puis nom du client ; acomptes compris, avoirs exclus ; au plus le reste), sinon recette sans facture (micro en franchise), sinon Ignorer. Sortie : URSSAF (période déclarée non payée de même total à l'euro, ou choisie) et TVA (« payée jusqu'au », fin du mois précédent par défaut). Les autres sorties ne sont pas à pointer. Un paiement pointé ne s'annule pas côté facture (`POINTE_SUR_RELEVE`) ; « Corriger cette facture » déplace le pointage sur le paiement reporté.
  - **Disponible net à la date du solde** (la plus ancienne si plusieurs comptes) : solde − cotisations URSSAF (micro : déclarées non payées + estimées « environ ») − TVA à reverser « au plus » (ventes seulement : biens à la facture, prestations à l'encaissement, ou à la facture si TVA sur les débits ; maximum prudent en attendant l'étape 3). Une opération pointée ne compte comme payée que si elle est au plus tard à la date du solde (après la revue). « Déjà payé » et « TVA payée jusqu'au » peuvent se noter sans opération, comptent tout de suite et s'annulent depuis « Mon disponible ». Relevé de plus de 7 jours signalé en ambre. Aucun conseil.
  - Carte d'accueil « N virements à pointer » (3 cartes au plus). Aucune dépendance, aucun nouveau service.
- **Raison :** CLAUDE.md §1 (pointage bancaire en 1 clic en V1, agrégation Bridge en V2), §3 (centimes, le LLM ne calcule jamais, isolation), §6 (paiements hors de portée de l'IA). Exigences de Nicolas du 2026-12-14 (PDF via Mistral contrôlé au centime, solde CSV demandé s'il manque, doublons du même jour légitimes). Conception `docs/superpowers/specs/2026-12-14-T2.4-etape2-design.md` et plan validés par Nicolas. Doc Mistral revérifiée le 2026-12-14 (limite de 8 pages d'annotation supprimée le 27/01/2026 ; présence du modèle sur l'adresse UE toujours à confirmer par `GET /v1/models`).
- **Limite acceptée :** un « Déjà payé » noté sans opération pour un paiement parti de ce compte après la date du relevé fait baisser les cotisations déduites trop tôt (le dirigeant l'utilise pour un paiement hors des relevés importés).

### ADR-032 : Factures électroniques avec SuperPDP — branchement et réception (T2.4, étape 3a)
- **Date :** 2026-12-14
- **Décision :**
  - **Découpage de l'étape 3** (choix de Nicolas) : 3a branchement + réception des factures fournisseurs ; 3b envoi des factures + statuts ; 3c e-reporting. 3a pour **toutes** les entreprises, Desktop et Mobile, dirigeant seulement.
  - **Branchement via Timbak, Timbak paie SuperPDP** (« marque grise », choix de Nicolas) : 0,01 € HT par facture, contrôle d'identité 2 € HT par entreprise, minimum 10 € HT par an (tarifs lus le 14/12/2026). Connexion OAuth 2.1 « authorization code » (obligatoire pour plusieurs entreprises), `code_challenge` S256 toujours envoyé (PKCE non documenté chez SuperPDP), secret client en `client_secret_basic`. Jeton chiffré en base (AES-256-GCM, module `crypto` de Node, clé `SUPERPDP_TOKEN_KEY`), jamais renvoyé ni journalisé. Jeton d'accès 30 min, jeton de renouvellement 1 an **renouvelé à chaque usage** : lecture planifiée, [Actualiser], envoi de statut, annuaire et débranchement sont **sérialisés par entreprise** (`withOrgSyncLock`, verrou transactionnel PostgreSQL) pour ne jamais perdre un jeton tourné ; un jeton n'est marqué « à reconnecter » que s'il est toujours celui qui a été refusé. Réglages : `SUPERPDP_MODE` (off / fake / sandbox / production ; bac à sable interdit avec `NODE_ENV=production`), `SUPERPDP_CLIENT_ID`, `SUPERPDP_CLIENT_SECRET`, `SUPERPDP_REDIRECT_URI` (https), `SUPERPDP_TOKEN_KEY`, `SUPERPDP_DAILY_ACTIVATIONS`. **Aucune nouvelle dépendance.**
  - **Contrôle d'identité verrouillé** (exigence de Nicolas) : seul le bouton « Activer » d'un `ADMIN` fabrique le lien vers l'inscription SuperPDP (jamais l'assistant : niveau 3, aucun outil, aucun brouillon ; jamais un salarié : 403). Conditions serveur : SIRET de l'entreprise vérifié (Sirene) — une entreprise saisie à la main pendant une panne de l'annuaire (ADR-021) passe par « Vérifier mon SIRET » sur l'écran d'activation, sans blocage — et email du dirigeant. **Une activation par SIREN dans tout Timbak** (index unique, débranché compris), lien de 10 minutes à usage unique lié à la session, un seul lien vivant par entreprise, 3 liens par entreprise sur 24 h, plafond global `SUPERPDP_DAILY_ACTIVATIONS` (20 par défaut) avec alerte journalisée. `startActivation` prend un **verrou transactionnel sur le SIREN** (`pg_advisory_xact_lock`) et compte les liens non expirés d'autres entreprises : deux entreprises Timbak au même SIREN ne peuvent pas lancer deux contrôles. Quand l'abonnement payant existera, l'activation sera réservée aux abonnés actifs.
  - **Exception assumée à l'isolation et à la non-énumération des SIRET d'ADR-021** (validée explicitement par Nicolas, choix 12) : le schéma `einvoice_private` contient des fonctions `SECURITY DEFINER` hors RLS, déclarées dans `rls-guard`, qui ne rendent qu'un oui/non ou le strict nécessaire : `siren_taken` (SIREN déjà activé ailleurs), résolution de l'empreinte du `state` au retour d'inscription (route publique sans jeton Timbak, limitée par adresse IP, session d'origine encore active exigée, `code` et `state` jamais écrits dans les journaux HTTP), compte global des activations du jour, liste des entreprises à lire toutes les 15 minutes. Un dirigeant connecté peut donc apprendre qu'un SIREN est « déjà activé » dans Timbak : c'est l'entorse à ADR-021, limitée par les plafonds de liens.
  - **SIREN débranché reste réservé** à son entreprise : « Débrancher » révoque le jeton (au mieux) mais laisse l'inscription à l'annuaire chez SuperPDP ; aucun autre compte Timbak ne peut reprendre ce SIREN. **Changement de SIRET** après activation (autre SIREN) : nouvelle activation refusée (`SIRET_CHANGE`), message au dirigeant.
  - **Annuaire** : SuperPDP inscrit l'entreprise pendant son parcours (`superpdp_send_and_receive=receive`, `superpdp_directory_entry_identifier`), et gère la reprise depuis une autre plateforme (email de confirmation, 5 jours, ligne « en erreur » pendant ce temps). Timbak lit l'état et l'affiche.
  - **Réception par interrogation** (SuperPDP n'a pas de webhook) : toutes les 15 minutes par BullMQ + [Actualiser] (une fois par minute). Factures `direction=in` puis événements, chacun après le dernier identifiant vu. Une page est lue **ligne par ligne** : une ligne illisible n'écarte pas les autres. Une facture est **toujours gardée**, même si son fichier est indisponible ; les fichiers manquants sont redemandés aux lectures suivantes (20 par passage, 31 derniers jours). Fichier d'origine et PDF lisible gardés **10 ans en base**, empreinte SHA-256, ajout seulement, 10 Mo au plus ; le PDF lisible n'est **pas doublé** s'il a la même empreinte que l'original. **Migration future** de ces fichiers vers un stockage S3 en UE (même chiffrement que les sauvegardes) quand le volume le demandera. Montants convertis par le code au centime ; totaux faux → « Montants à vérifier » (ambre), jamais corrigés ; **devise autre que l'euro → aucun montant affiché** (à regarder sur le PDF). Historique importé au premier branchement (« Déjà traitées avant Timbak »). Statuts émis ailleurs repris, SuperPDP fait foi. Contenu fournisseur = donnée, aucun appel à l'IA.
  - **Statuts envoyés** (niveau 3 pour l'IA) : « C'est bon » = `fr:205`, « Je l'ai payée » = `fr:211` avec la date, « Refuser » = `fr:210` avec **un des 4 motifs officiels** (montant faux → `MONTANTTOTAL_ERR`, TVA fausse → `TX_TVA_ERR`, déjà reçue → `DOUBLE_FACT`, pas commandé → `TRANSAC_INC`) + note libre facultative ; la liste CDAR n'a pas de code « autre ». **Refus possible seulement avant « C'est bon »** (la transition 205 → 210 n'est pas documentée) ; une facture `PAYEE` ou `REFUSEE` est finale (409). Envoi 5 s après le clic (bandeau [Annuler]), **un seul essai** : la demande est **réclamée en base avant l'appel** (passage à « incertaine ») et la tâche n'est jamais rejouée après un plantage (`maxStalledCount: 0`), donc un statut n'est jamais envoyé deux fois. Réponse incertaine → « Envoi à vérifier », tranché par la lecture suivante ; si notre statut n'apparaît jamais, le dirigeant peut débloquer la facture à la main après une actualisation. Journal `audit_logs` à chaque étape.
  - **Tables** (migration `0016_einvoice.sql`, RLS forcée, `ADMIN` et `SYSTEM` seulement, tests d'isolation) : `einvoice_connections`, `einvoice_activation_links`, `received_invoices` (champs reçus figés par déclencheur), `received_invoice_files`, `received_invoice_vat`, `einvoice_status_requests`, `einvoice_events`.
  - **Écrans** : Réglages › « Factures électroniques » (Activer, Débrancher), onglet « Factures reçues » (« À regarder », détail avec PDF, trois gestes), carte d'accueil « N factures fournisseurs à regarder » (3 cartes au plus). Aucun mot technique : « plateforme officielle », « contrôle d'identité ».
- **Raison :** obligation de réception au 1er septembre 2026 (CLAUDE.md §4), SuperPDP sous-traitant autorisé (CLAUDE.md §2). Doc SuperPDP lue le 14/12/2026 (OpenAPI 1.42.0.beta du 27/11/2026, articles de doc) : **données hébergées en France**, OAuth 2.1, jetons ci-dessus, révocation `/oauth2/revoke`, limites 20 requêtes/s par IP et 86 400 par 24 h par entreprise (429 + Retry-After), statuts `fr:204` à `fr:212` et `fr:220`. Conception `docs/superpowers/specs/2026-12-14-T2.4-etape3-design.md` et plan validés par Nicolas le 2026-12-14 avec ses 5 ajustements.
- **Limite connue (relecture) :** le retour d'inscription n'est pas lié au navigateur qui a lancé le lien (le Desktop ouvre le navigateur du système, un cookie ne suivrait pas). Un tiers pourrait brancher une entreprise à son compte Timbak seulement si le vrai dirigeant terminait l'inscription SuperPDP **et** le contrôle d'identité depuis un lien envoyé par ce tiers. Risque jugé faible ; à revoir si un incident ou un audit le demande.
- **À vérifier sur le bac à sable avant la production :** acceptation du PKCE, orthographe exacte des codes motif, `client_secret_basic`, ordre des événements, qu'une reconnexion ne refacture pas le contrôle d'identité. Avant la production : déclarer l'application Timbak chez SuperPDP (adresse de retour) et mettre les secrets dans `.env`.

### ADR-033 : Factures électroniques avec SuperPDP — envoi de nos factures et statuts (T2.4, étape 3b)
- **Date :** 2026-12-14
- **Décision :**
  - **Qui part par la plateforme** : facture, acompte, solde et avoir émis par une entreprise branchée (ADR-032) à un **client professionnel avec SIREN inscrit à l'annuaire**. Avoir et « Corriger » suivent la facture d'origine (déposés seulement si elle l'a été). Particuliers et étranger : 3c. Desktop et Mobile, dirigeant seulement.
  - **Approche A** : Timbak envoie à SuperPDP son PDF + les données de la facture au modèle EN 16931 (JSON) ; SuperPDP fabrique le fichier officiel (`invoices/convert`), que Timbak **garde avant le dépôt** (`einvoice_outgoing_files`, empreinte SHA-256, ajout seulement, empreinte reportée au journal). Données construites par une fonction pure (`buildEnInvoice`) à partir de la **copie figée à l'émission** : solde = une ligne de quantité −1 par taux pour la part payée en acomptes (lignes = total HT, prix net positif) ; avoir `381` en montants positifs ; franchise = un seul groupe de TVA `E`, code `VATEX-FR-FRANCHISE`, SIREN en identifiant fiscal.
  - **Copie figée de la facture** (migration **0018** ajoutée pendant l'exécution, à signaler) : `einvoice_invoice_data` (JSON figé, écrit dans la transaction d'émission, ajout seulement, RLS dirigeant/tâche de fond). Conséquence : une facture émise avant 3b ne peut pas partir par la plateforme (« envoyez-la par email »).
  - **Vérification à blanc avant le numéro** : l'aperçu émet la facture dans une transaction **annulée exprès** (aucun numéro consommé), puis fait convertir et valider ce fichier par SuperPDP, hors de tout verrou. Refus → raisons en mots simples, « Émettre » bloqué à l'écran jusqu'à correction ; plateforme en panne → « Vérification impossible », émission permise (la facturation n'est jamais bloquée). Annuaire lu **hors transaction**.
  - **Un seul bandeau de 5 s** (ajustement de Nicolas) : celui d'ADR-028, au texte « Émission et envoi par la plateforme dans 5 s » ; [Annuler] n'enregistre rien. Le dépôt est mis en file dans la transaction d'émission et part **aussitôt** (BullMQ). Annuaire en panne à l'émission → « Pas envoyée » + [Envoyer par la plateforme].
  - **Un seul essai par dépôt** : réclamation `EN_ATTENTE → INCERTAIN` avant l'appel, jamais rejoué, `external_id` = identifiant de l'essai (pas de filtre `external_id` côté SuperPDP : relecture des factures envoyées depuis un curseur). Incertain retrouvé → déposée ; absent d'une relecture complète **et** réclamé il y a plus de 10 minutes → « Pas envoyée » (après la revue : jamais de double dépôt par enregistrement différé). Un incertain de moins de 2 minutes s'affiche « Envoi en cours ». Index uniques : un essai vivant, un dépôt réussi par facture.
  - **Lecture planifiée** (ordre) : branchement (3a) → dépôts dus → incertains tranchés → statuts de nos factures rangés **avant** que le curseur d'événements avance → « Encaissée ». Étiquette déduite de l'ensemble des statuts : rejet (`api:invalid`, `api:rejected`, `fr:213`, `fr:501`) > refus `fr:210` (motif + note) > approuvée `fr:205` > reçue > déposée. Rejet ou refus → « Corrigez-la » (avoir + copie, ADR-028) et carte d'accueil.
  - **« Encaissée » (`fr:212`)** : mis en file quand un paiement est noté ou pointé (ou à la mise en dépôt pour les paiements déjà notés), envoyé à la lecture suivante avec `reported_data` (montant TTC, date), **seulement pour les prestations et acomptes**, pas si TVA sur les débits (lue dans la copie figée), jamais pour un avoir ; franchise comprise (FAQ impots.gouv du 01/09/2026). Paiement annulé avant l'envoi → rien ne part ; après → rien n'est défait (correction en 3c). Un essai par paiement ; plateforme saturée ou accès refusé → remis en attente (migration **0019**, garde propre aux signalements) ; un `fr:212` déjà rattaché ne tranche jamais un autre paiement.
  - **Email** : le bouton existant reste ; pour une facture partie par la plateforme, l'email ajoute « Copie : la facture officielle vous a été transmise par votre plateforme de facturation. »
  - **Tables** : migration 0017 (`einvoice_outgoing`, `einvoice_outgoing_files`, `einvoice_outgoing_events`, `einvoice_payment_reports` ; RLS forcée, `ADMIN` + `SYSTEM`, clés étrangères composées, gardes d'état), 0018, 0019. Journal : `EINVOICE_SENT`, `EINVOICE_SEND_FAILED` (avec empreinte), `EINVOICE_PAYMENT_REPORTED`. Niveau 3 pour l'IA : aucun outil, test de frontière. Aucune dépendance.
- **Raison :** émission obligatoire au 1er septembre 2027 (CLAUDE.md §4). Conception `docs/superpowers/specs/2026-12-14-T2.4-etape3b-design.md` et plan validés par Nicolas le 2026-12-14 (dépôt dès l'émission, 5 ajustements). Doc SuperPDP relue le 14/12/2026 (OpenAPI 1.42.0.beta) : `invoices/convert`, `validation_reports`, `POST /invoices` (`external_id` ≤ 64), `invoice_events` avec `reported_data`, annuaire `french_directory/entries`. Revue indépendante (Fable) : 1 critique (franchise) et 6 importants corrigés avec un test.
- **À vérifier sur le bac à sable avant la production :** codes de type 380/381/386 et références d'avoir, code de franchise, codes d'unités, ligne d'acompte à quantité −1, forme de `reported_data` pour un paiement partiel, adresse électronique à suffixe, délai `api:uploaded` → `fr:201`, plus les 5 points de 3a.

### ADR-034 : Déclarations des ventes aux particuliers et de leurs encaissements via SuperPDP (T2.4, étape 3c)
- **Date :** 2026-12-14
- **Décision :**
  - **Approche B (totaux par jour)** (choix de Nicolas) : les ventes aux particuliers (factures, acomptes, soldes, avoirs, recettes sans facture) partent en **totaux par jour, par catégorie (biens / prestations) et par taux** (`/b2c_transactions`), les encaissements de prestations en totaux par jour et par taux (`/b2c_payments`). Aucune donnée de client ne part. SuperPDP agrège et transmet à l'administration selon le régime envoyé par `PATCH /companies` (`vat_exemption`, `monthly`, `quarterly`, `has_vat_on_debits`).
  - **Étranger repoussé** (option C, choix de Nicolas) : champ `pays` sur le client (FR par défaut), copié dans la facture figée. Client hors France, particulier d'un autre territoire (métropole ↔ DOM, DOM ↔ DOM), COM et TAAF (codes postaux 975, 977, 978, 984, 986, 987, 988, plus Saint-Barthélemy 97133 et Saint-Martin 97150 malgré leur 971 : collectivités hors du champ de la TVA, art. 294 CGI, confirmé par Nicolas le 14/12) : **jamais déclarés**, montrés « À regarder : à déclarer à part pour l'instant ». Les règles de TVA export/UE et leur déclaration = tranche dédiée avant septembre 2027.
  - **Guyane et Mayotte** : hors champ (art. 294-1 CGI, confirmé par Nicolas), rien n'est déclaré, libellé « Votre territoire n'est pas concerné pour vos opérations locales ».
  - **Plancher** : rien avant `max(01/09/2027, première activation)`. **Nuit** : entre 01:00 et 01:59 à l'heure du territoire ; « aujourd'hui » = date du territoire (ADR-028). Un jour part la nuit suivante, une seule fois.
  - **Négatifs à leur date** : avoir, annulation de paiement, remboursement partent en négatif au jour où ils sont notés ; une annulation ne part que si l'élément annulé est **parti** (revue I4) ; annulés tous deux avant l'envoi, aucun ne part.
  - **Professionnel français jamais compté avec les particuliers** : s'il n'est pas passé par la plateforme, « À regarder ». Particulier sans code postal ou client sans type : « À regarder ». Totaux impossibles à répartir : « À regarder » (revue C2), jamais perdus.
  - **Réglage « TVA chaque mois / chaque trimestre »** pour les entreprises qui facturent la TVA (copie des réglages fiscaux, `PUT /settings/vat-period`) ; sans lui, rien ne part et l'écran le demande.
  - **Levée du refus d'ADR-030** : une recette sans facture est permise quand l'entreprise facture la TVA, avec un **taux obligatoire** (`vat_bp`, parmi les taux confirmés) ; le livre des recettes et l'URSSAF la comptent **hors taxe**. Le pointage bancaire d'une recette avec TVA reste refusé (suivi).
  - **Envoi** : réclamé (« incertain ») avant l'appel, tranché sur la réponse ; un envoi incertain est retrouvé en relisant les 200 derniers enregistrés chez la plateforme, **identifiants déjà connus écartés d'abord** ; introuvable après 10 minutes, il repart. Envois de **150 totaux au plus**, et rien de la même sorte ne part après un incertain la même nuit (revue I5). Refus de la plateforme : [Réessayer] (même contenu, journalisé) ; sa réponse brute reste en base et au journal, jamais à l'écran (revue I7). Refus de l'administration : alerte au support, rien n'est renvoyé, bloque l'écran 90 jours après la fin de la période (revue I6).
  - **Verrou par entreprise** partagé avec la lecture (3a/3b) ; occupé → tâche repoussée de 5 s, jamais perdue (revue C1).
  - **« Mes déclarations »** : état (à jour / en retard / refusée), périodes avec les montants **calculés par Timbak**, fenêtre d'envoi, transmissions lues chez la plateforme, « À regarder ». Carte d'accueil seulement pour le rythme de TVA ou un blocage.
  - **Niveau 3 pour l'IA** : aucun outil de l'assistant ne lit ni ne déclenche une déclaration (test de frontière).
  - **Tables** (migration `0020`) : `einvoice_reports`, `einvoice_report_items`, `einvoice_platform_reportings`, colonnes de régime envoyé, `vat_period`, `clients.country`, `receipt_entries.vat_bp` ; RLS forcée, `ADMIN` + `SYSTEM`, clés étrangères composées, tests d'isolation.
- **Raison :** e-reporting obligatoire au 1er septembre 2027 (CLAUDE.md §4) ; BOFiP DECLA-20-30-50/-60 du 30/09/2026 (franchise : par bimestre civil, entre le 25 et la fin du mois suivant ; régime réel : par mois). Doc SuperPDP lue le 14/12/2026 (OpenAPI 1.42.0.beta). Conception `docs/superpowers/specs/2026-12-14-T2.4-etape3c-design.md` et plan validés par Nicolas le 2026-12-14 avec 5 ajustements.
- **À vérifier sur le bac à sable avant la production :** forme exacte des corps `b2c_transactions` / `b2c_payments`, catégories TLB1/TPS1, taux décimaux, statuts `ppf:ereporting-*`.
