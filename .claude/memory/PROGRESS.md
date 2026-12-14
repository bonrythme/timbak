# PROGRESS.md — Feuille de route & État d'avancement (V1)

> **Règle pour Claude :** Lire ce fichier en début de session. Mettre à jour le statut et la section « État actuel » **immédiatement après chaque tranche terminée** (une fois `pnpm typecheck`, `pnpm test`, Playwright et la revue indépendante éventuelle validés).

## État actuel

* **Phase en cours :** Phase 1 — Prise de poste & Cœur IA Borné

* **Prochaine tranche à lancer :** `T2.3` étape 2 — acompte et solde (l'étape 1 est livrée : factures, avoirs, paiements notés, envoi par email, PR en attente de fusion). Puis `T2.4`. Les brouillons hors-ligne des devis passent en T3.2. À placer plus tard : écran « Ma façon de travailler » dans les réglages ; écran pour archiver un client (modifier un client existe depuis T2.3).

* **Bloqueurs :** Aucun. Avant la mise en ligne : Nicolas crée son compte sur portail-api.insee.fr et place la clé dans `SIRENE_API_KEY` (`.env`, jamais lu par Claude) ; il coupe l'entraînement chez Mistral et Gladia et crée le compte Gladia en région Europe (`docs/ops-fournisseurs-ia.md`).

* **À faire avant chaque 1er janvier :** revérifier les taux fiscaux sur les sources officielles et ajouter les lignes de l'année (ADR-020). Prochaine échéance : 1er janvier 2027.

## Phase 0 — Fondations, Sécurité & Socle Fiscal

*Objectif : poser un socle hermétique (RLS, rôles, fiscalité versionnée) avant toute fonctionnalité métier.*

* \[x\] **T0.1 — Initialisation Monorepo & Infra locale**

  * Workspaces pnpm (`apps/desktop`, `apps/mobile`, `apps/api`, `packages/shared`, `packages/db`), TypeScript strict, Vitest, Playwright, Docker Compose (PostgreSQL 16 + Redis).

* \[x\] **T0.2 — Auth, Organisations, Rôles (`ADMIN` / `FIELD`) & PostgreSQL RLS** `[Revue indépendante requise]`

  * Tables `organizations` et `users`, politiques RLS activées, helper `withOrgContext(orgId)`, test d'intégration prouvant l'isolation stricte entre `orgA` et `orgB`.

* \[x\] **T0.3 — Table `tax_rates` versionnée (La Réunion + Métropole)** `[Revue indépendante requise]`

  * Stockage des taux en points de base entiers (`850`, `2000`, etc.) par territoire et date d'effet + seed initial (La Réunion & France métropolitaine) + tests unitaires.

## Phase 1 — Prise de poste & Cœur IA Borné

*Objectif : permettre l'onboarding en < 2 min et verrouiller le moteur d'actions IA avant de brancher les modules.*

* \[x\] **T1.1 — Onboarding SIRET/NAF, Mémoire d'entreprise & Signature dirigeant** — étapes 1 et 2 faites (ADR-021)

  * \[x\] Étape 1 : Module unique API Sirene (identité, forme juridique, NAF), sélection du Pack Métier, confirmation explicite des taux fiscaux par le dirigeant, option `has_accountant` (oui/non), génération du JSON Mémoire d'entreprise (3 questions ou import 2 PDF — import livré le 2026-12-13, ADR-024).

  * \[x\] Étape 2 : Capture de la **signature du dirigeant** (doigt/souris/photo nettoyée) + génération automatique du **tampon d'entreprise** (stockage isolé par RLS, `ADMIN` uniquement — ADR-016).

* \[x\] **T1.2 — Moteur `pending_actions` & Délai d'annulation 5s** `[Revue indépendante requise]`

  * Table `pending_actions` (`PENDING_APPROVAL`), route `POST /actions/:id/approve` (ADMIN uniquement) planifiant un job BullMQ différé de `5000 ms`, route `POST /actions/:id/cancel` et bandeau UI **\[Annuler\]**.

* \[x\] **T1.3 — Connecteurs IA isolés, Registre d'outils & Plafond mensuel** `[Revue indépendante requise]`

  * Modules uniques Mistral AI (sorties structurées) et Gladia (STT), encapsulation `<untrusted_data>`, registre centralisé des outils IA séparant strictement Niveau 1 (lecture/classement interne) et Niveau 2 (écriture unique dans `pending_actions`), avec tests unitaires prouvant qu'aucun outil externe ou Niveau 3 (dont la signature dirigeant) n'est appelable par le LLM. Compteur mensuel par organisation en centimes d'euros (ADR-011) avec alerte 80 % et dégradation douce à 100 %.

## Phase 2 — Cycle Commercial, Stock & Facturation (Cœur Financier)

*Objectif : délivrer la première victoire en 90 secondes (devis signé → facture conforme → trésorerie nette).*

* \[x\] **T2.1 — Catalogue & Stock vendable** (ADR-025)

  * Table articles, calcul déterministe `stock_vendable = physique - réservé` dans `packages/shared` (TDD), écran catalogue sobre.

* \[x\] **T2.2 — Devis (voix/texte), Signature dirigeant 1 clic & Réservation du stock**

  * Étape 1 livrée le 2026-12-13 (ADR-026) : clients, devis, signature + tampon + date sur le PDF, journal `audit_logs` SHA-256, accord du client → réservation du stock. Étape 2 livrée le 2026-12-14 (ADR-027) : envoi par email avec le PDF vérifié, dictée qui crée un brouillon. Hors-ligne déplacé en T3.2.
  * Brouillons locaux SQLite hors-ligne, création assistée par voix/texte, apposition en 1 clic de la signature dirigeant + tampon + date sur le PDF (avec trace `audit_logs` `SHA-256` — ADR-016), passage au statut `ACCEPTED` déclenchant la réservation de stock.

* \[ \] **T2.3 — Facturation immuable, Numérotation serveur & Avoirs** `[Revue indépendante requise]` — étape 1 livrée (ADR-028), étape 2 (acompte et solde) à faire

  * Calcul TVA arrondi sur le total par taux (EN 16931 / ADR-006), numérotation séquentielle sans trou (`SELECT ... FOR UPDATE`), trigger PostgreSQL d'immutabilité (`ISSUED`), gestion des avoirs et table `audit_logs` (*append-only*).

* \[ \] **T2.4 — SuperPDP (Factur-X), Livre des recettes & URSSAF** `[Revue indépendante requise]`

  * Module unique SuperPDP (émission/réception Factur-X), pointage bancaire 1 clic (V1), calcul du disponible net, livre des recettes et projection des seuils TVA (micro-entreprise).

* \[ \] **T2.5 — Relances d'impayés (J+3, J+10, J+20)**

  * Détection BullMQ des factures échues, création de brouillons dans `pending_actions` (1 clic par envoi en V1), envoi via module unique Brevo.

* \[ \] **T2.6 — Analyse d'activité & Rentabilité (Pilotage de gestion)** `[Revue indépendante requise]`

  * S'appuyer sur `skill-analyse-activite.md` et ADR-017. Calculs déterministes en centimes dans `packages/shared/src/analytics/` (rentabilité par client, par type de mission, répartition des frais saisis, taux de transformation devis, évolution mensuelle) couverts par Vitest.

  * Synthèse dirigeant via Mistral AI (3 constats max en sortie structurée Zod, zéro calcul IA), écran dédié réservé au rôle `ADMIN` (RLS) sans jargon comptable, et export PDF/CSV mensuel ou trimestriel.

## Phase 3 — Moteur Terrain TPE & Dossiers Administratifs

*Objectif : éliminer le chaos WhatsApp des équipes (atelier, boutique, déplacement, chantier) et sécuriser les dossiers administratifs clients.*

* \[ \] **T3.1 — Missions & Mode Terrain Mobile (Capacitor)** `[Revue indépendante requise]`

  * Objet `Mission` (libellé caméléon selon NAF : Commande, Dossier, Intervention, Chantier), écran mobile 2 boutons (**Photo** + **Vocal**, contraste ≥ 7:1, cibles ≥ 48 px) utilisable en atelier, boutique ou déplacement, filtrage serveur strict via `FieldMissionDTO` (zéro donnée financière ni signature exposées à `FIELD`).

* \[ \] **T3.2 — Synchronisation hors-ligne & Routeur IA (4 intentions)**

  * Sync SQLite (`append-only` pour médias/notes, LWW pour brouillons — ADR-008), transcription Gladia, routage Mistral vers les 4 intentions (*Statut, Preuve, Ressource/Incident, Opportunité*).

* \[ \] **T3.3 — Dossiers administratifs & Signature de PDF externes (Justificatifs, Contrats, Attestations)**

  * Checklists automatiques adaptées par prestation, lien de dépôt client sécurisé sans compte, contrôle qualité Mistral Vision (netteté, date, complétude), relances ciblées (`pending_actions`).

  * Pose libre en 1 clic de la **signature dirigeant + tampon + date** sur tout PDF externe importé (contrats, formulaires administratifs, attestations) avec journal d'audit `SHA-256`, avant envoi mail (Brevo) ou export ZIP normé.

## Phase 4 — Planning, Proactivité & Mise en Production

*Objectif : boucler l'assistant de direction autonome et préparer le déploiement commercial.*

* \[ \] **T4.1 — Planning synchronisé & Demandes entrantes**

  * Sync agenda (Google/Outlook) + 3 règles (plages, marge, délai), lien de demande structuré + transfert email 1 clic, protocole feu tricolore (Vert / Orange / Rouge).

* \[ \] **T4.2 — Boucle proactive `Heartbeat` (Briefing & Radar)**

  * Cron 07h30 (0 appel LLM si rien à signaler, sinon 3 cartes max sur l'écran d'accueil), Cron 16h30 (Radar à promesses clients non tenues).

* \[ \] **T4.3 — Packaging Desktop/Mobile, Stripe Billing & Sauvegardes** `[Revue indépendante requise]`

  * Build Tauri v2 (signature + auto-updater) et Capacitor, abonnement dirigeant via Stripe Billing, script `pg_dump` chiffré S3 UE + test de restauration mensuel automatisé (ADR-012) + purge médias RGPD (ADR-013).

  * **Avant le premier client payant :** vérifier les réglages obligatoires des sous-traitants (ADR-015) : endpoints et traitement strictement en UE pour Mistral AI, Gladia, Brevo et SuperPDP, opt-out explicite de l'entraînement des modèles chez Mistral AI et Gladia, un seul module isolé par fournisseur avec mocks Vitest.

## Journal des sessions

*(À compléter par Claude après chaque tranche terminée : date, tranche, tests validés, remarques.)*

* **2026-12-13 — T0.1 terminée.** Monorepo pnpm (6 paquets : `apps/api`, `apps/desktop`, `apps/mobile`, `packages/shared`, `packages/db`, `packages/ui` — ADR-018), TypeScript 7 strict, Vitest 5, Playwright 1.66, Docker Compose PostgreSQL 16 + Redis 7. Vérifié : `pnpm typecheck` OK, `pnpm test` OK (9 tests), `pnpm test:integration` OK (connexion PostgreSQL 16), `pnpm test:e2e` OK sur Desktop et Mobile (titre affiché, fond `#131314`, police 16 px, zéro erreur console), `scripts/check-strict.sh` OK, `cargo check` de la coquille Tauri OK. Remarques : Vite et tsx ajoutés (validés par Nicolas) ; identifiants `fr.timbak.desktop` et `fr.timbak.mobile` ; projets natifs Android/iOS et installateurs reportés à T3.1/T4.3 ; pas encore de logo officiel (icône vide) ; shadcn/ui sera initialisé dans `packages/ui` à la première carte (T1.1). Pas de revue indépendante requise.

* **2026-12-13 — T0.2 terminée.** Connexion dirigeant par email + code à 6 chiffres (Brevo, module unique), salarié par code d'accès 24 h, sessions opaques 90 jours, écran « Mon équipe » (ADR-019). Tables `organizations`, `users`, `sessions`, `login_codes`, `pairing_codes` avec RLS activée et forcée, rôle API `timbak_app` sans exemption, fonctions pré-connexion `auth_private.*` (rôle `timbak_auth`), clés étrangères composées par entreprise, `withOrgContext`. Vérifié : `pnpm typecheck` OK, `pnpm test` OK (39), `pnpm test:integration` OK (63, dont isolation orgA/orgB et garde-fou RLS), `pnpm test:e2e` OK (Desktop : inscription → connexion → ajout salarié ; Mobile : code d'accès, pas de « Mon équipe »), `check-strict` OK. Revue indépendante (agent Fable) : aucune fuite entre entreprises ; corrigés avant fusion : délai de réponse révélant un compte, erreurs internes renvoyées au client, migrations dépendantes d'un administrateur (documenté), plafond d'essais par compte et par adresse, liens entre entreprises via clés étrangères, nouvelle inscription sans code. Nouvelle dépendance : `@fastify/cors` (validée). Reste à décider plus tard : stockage chiffré du jeton sur l'appareil, QR code (T3.1), nettoyage des comptes non confirmés (T1.2).

* **2026-12-13 — T0.3 terminée.** Table de référence `tax_rates` commune et en lecture seule (ADR-020) : TVA, cotisations URSSAF micro-entrepreneur, formation professionnelle et versement libératoire pour la métropole et La Réunion, en points de base, versionnés par date d'effet, avec les 3 périodes réunionnaises selon l'ancienneté. Ajout seulement (déclencheur), source et date de vérification sur chaque ligne. Logique pure `findRate`, `applicableRates`, `urssafPeriod` dans `packages/shared`, route `GET /tax-rates` (dirigeant uniquement). Taux vérifiés sur les sites officiels le 13/12/2026 et validés par Nicolas (BNC 2026 = 25,6 % ; une ancienne page URSSAF indiquant 26,1 % est périmée). Vérifié : `pnpm typecheck` OK, `pnpm test` OK (65), `pnpm test:integration` OK (82, dont table en lecture seule pour l'API, déclencheur toujours actif, cohérence des lignes, égalité base/code et garde RLS), `pnpm test:e2e` OK (non-régression ; pas d'écran en T0.3), `check-strict` OK. Revue indépendante (agent Fable) : aucun problème critique, aucune écriture possible pour l'API ; corrigés avant fusion : date de vérification et source renvoyées avec chaque taux, dates avant l'an 2000 refusées proprement, contrôles de cohérence en base, déclencheurs actifs même en mode réplication, garde RLS sur les droits effectifs. À trancher avant T2.3 : comment un document émis garde le taux utilisé (ADR-020). Remarques : `@timbak/db` dépend désormais de `@timbak/shared` (interne) ; reportés : confirmation des taux par le dirigeant (T1.1), ACRE, seuils de TVA et plafonds (T2.4), Corse et autres DOM.

* **2026-12-13 — T1.1 étape 1 terminée (PR en attente de fusion).** Parcours d'inscription du dirigeant en 5 écrans (ADR-021) : entreprise (SIRET → annuaire officiel, ou saisie manuelle), métier (suggéré d'après le code d'activité, NAF rév. 2 et NAF 2025), taux (territoire et date de début pré-remplis, liste exacte confirmée et conservée en ajout seulement, ou « Je confirmerai plus tard »), comptable, Mémoire d'entreprise (3 questions, ou plus tard). Accueil : carte « Confirmer vos taux » ou « Vos taux ont changé ». shadcn/ui initialisé dans `packages/ui` (6 dépendances validées). Module unique API Sirene 3.11 + annuaire fictif pour le développement (`SIRENE_MODE=fake`, refusé en production). Vérifié : `pnpm typecheck` OK, `pnpm test` OK (109), `pnpm test:integration` OK (96, dont isolation des 2 nouvelles tables, ajout seulement, 403 pour le salarié), `pnpm test:e2e` OK (Desktop 5, Mobile 3 : parcours complet, saisie manuelle, recherche limitée, salarié jamais dans le parcours, aucun mot interdit, cibles ≥ 48 px), `check-strict` OK. Revue indépendante (agent Fable) : isolation, rôles, clé et confirmation des taux jugés sûrs ; corrigés avant PR : entreprise créée avant 2000 (erreur 500), date de création de l'entreprise plutôt que de l'établissement, recherche limitée → saisie manuelle, anomalies de l'annuaire journalisées sans la clé, caractères de contrôle, redirections refusées. Petits points reportés : voir la PR. À savoir : api.insee.fr est inaccessible depuis l'environnement de Claude, l'annuaire réel n'est testé qu'avec des réponses simulées ; la valeur exacte de nomenclature NAF 2025 renvoyée par l'INSEE est à vérifier en janvier 2027. Reporté : import PDF de la Mémoire (après T1.3).

* **2026-12-13 — T1.1 étape 2 terminée (PR en attente de fusion).** 6e écran du parcours « Votre signature » : dessin au doigt, à la souris ou au stylet, ou photo nettoyée sur l'appareil (fond rendu transparent, recadrage ; la photo ne part jamais). Aperçu du tampon généré à la volée (SVG : raison sociale, adresse, SIRET). « Plus tard » possible : carte « Enregistrer votre signature » sur l'accueil. Table `leader_signatures` (migration 0005) : image PNG ≤ 200 Ko, RLS forcée à double condition (bonne entreprise **et** rôle dirigeant), ni modification ni suppression (seule la date de remplacement), une seule signature active. Routes dirigeant uniquement : enregistrer, lire, tampon, plus tard. Aucune dépendance, aucun service externe, aucun appel IA. Vérifié : `pnpm typecheck` OK, `pnpm test` OK (124), `pnpm test:integration` OK (109, dont salarié de la même entreprise qui ne lit rien au niveau de la base, envois simultanés, images invalides refusées sans erreur 500), `pnpm test:e2e` OK (Desktop 6, Mobile 3), `check-strict` OK. Revue indépendante (agent Fable) : aucun point critique ; corrigés avant PR : sortie « Retour » depuis l'accueil, PNG tronqué refusé, caractères de contrôle, nom trop large dans le tampon, écran figé si la photo ne peut être traitée. À faire en T2.2 : apposition sur PDF, journal d'audit, police du tampon à figer.

* **2026-12-13 — T1.2 terminée (PR en attente de fusion).** Moteur d'actions à valider (ADR-022) : tables `pending_actions` et `pending_action_events` (RLS entreprise, `ADMIN` et contexte technique `SYSTEM` seulement, déclencheurs : contenu figé avec son empreinte, transitions autorisées, validation et annulation par le dirigeant seul, aucune suppression). Validation → réveil BullMQ à 5 s → worker séparé qui envoie au plus une fois ; [Annuler] ramène à « À valider » ; filet de sécurité toutes les 60 s (rôle `timbak_jobs`). Premier exécuteur : email via Brevo (module unique), nom de l'entreprise en expéditeur, réponses vers le dirigeant. Écrans : carte « N actions à valider » sur l'accueil, liste, « Vérifier avant envoi » (destinataire, objet, texte exacts), « Ajuster », bandeau « Envoi programmé — Annuler (5 s) » en bas d'écran. Dépendances validées : `bullmq`, `ioredis`. Vérifié : `pnpm typecheck` OK, `pnpm test` OK (149), `pnpm test:integration` OK (161, dont isolation orgA/orgB, salarié sans accès, un seul envoi en cas de concurrence, réveil perdu replanifié, envoi bloqué marqué non confirmé), `pnpm test:e2e` OK (Desktop 10, Mobile 5 : valider, annuler, ajuster, refuser, salarié sans accès), `check-strict` OK. Revue indépendante (agent Fable) : aucun point critique ; corrigés avant PR : action créée déjà validée, validation possible par une tâche de fond, contenu modifiable sans son empreinte, panne réseau affichée « Pas parti » (désormais « Envoi non confirmé »), adresses de test livrables. Petits points reportés : voir la PR. Non fait : nettoyage des comptes jamais confirmés (ADR-019), à replacer dans une tranche.

* **2026-12-13 — T1.3 terminée (PR en attente de fusion).** Assistant borné (ADR-023) : modules uniques `providers/mistral.ts` (`https://api.eu.mistral.ai`, sorties structurées strictes, modèle vérifié au démarrage) et `providers/gladia.ts` (`https://eu.api.gladia.io`, `solaria-3`, suppression systématique chez Gladia) ; emballage `<untrusted_data>` ; registre fermé = matrice de CLAUDE.md (seul `create_draft_email` branché, les 8 autres « prévus » avec leur tranche) ; choix d'outil par format imposé (choix de Nicolas) ; exécuteur borné (4 étapes, 1 brouillon, source `ia:<tâche>`) ; table `ai_usage` (migration 0007, RLS forcée, lecture dirigeant/tâches de fond, écriture tâches de fond, ajout seulement) ; budget ADR-011 (mois de Paris, arrondi au centime supérieur, tarifs datés en code) ; route `GET /ai/budget` (dirigeant) ; carte d'accueil à 80 %/100 % (3 cartes max) ; script `dev:ia`. Aucune dépendance ajoutée. Vérifié : `pnpm typecheck` OK, `pnpm test` OK (208), `pnpm test:integration` OK (187, dont isolation ai_usage A/B, salarié sans accès base et route, budget dépassé : facultatif refusé, essentiel passe), `pnpm test:e2e` OK (Desktop 13, Mobile 6), `check-strict` OK. Revue indépendante (agent Fable) : aucun point critique ; corrigés avant PR : démarrage refusé si Mistral simplement injoignable (désormais : démarre, avertit), compteur en panne qui faisait perdre un résultat payé, test des exécutions simultanées au seuil, vocal perdu sur une micro-coupure Gladia, troncature au milieu d'un émoji, outil qui échoue sans réponse propre. Petits points reportés : voir la PR. À savoir : aucun appel réel possible depuis l'environnement de Claude (tests simulés) ; acceptation de `anyOf` en mode strict par Mistral à vérifier au premier essai réel.

* **2026-12-13 — Import de 2 anciennes factures dans la Mémoire terminé (PR en attente de fusion).** Bouton « Remplir à partir de 2 anciennes factures » à l'étape « Votre façon de travailler » (ADR-024) : lecture de document Mistral à l'adresse européenne (module unique `providers/mistral.ts`, 3 pages max, réponse imposée), route `POST /company/memory/proposal` (dirigeant, PDF ≤ 5 Mo, **aucune écriture**), logique pure `buildMemoryProposal` (prix recopié puis converti par le code, moyenne au centime le plus proche, 5 prestations max, données client écartées), formulaire pré-rempli avec bandeau ambre, enregistrement uniquement au clic. Colonne `pages` dans `ai_usage` (migration 0008), tarif 550 millièmes de centime par page. Aucune dépendance. Bouton caché si le modèle n'est pas servi en Europe. Vérifié : `pnpm typecheck` OK, `pnpm test` OK (273), `pnpm test:integration` OK (194, dont salarié 403, pas un PDF 415, > 5 Mo 413, Mémoire inchangée, budget, journaux sans contenu), `pnpm test:e2e` OK (Desktop 18, Mobile 11 : import de 2 factures, document refusé, saisie du dirigeant jamais effacée, formulaire figé pendant la lecture, bouton caché si indisponible), `check-strict` OK. Revue indépendante (agent Opus, Fable indisponible — choix de Nicolas) : aucun point critique ; corrigés avant PR : saisie du dirigeant effacée par l'import, saisie pendant la lecture écrasée, PDF d'une page (nouvel essai page 0). Petits points reportés : voir la PR. À savoir : présence de l'OCR sur l'adresse européenne non confirmée (proxy) : à vérifier au premier démarrage réel.


* **2026-12-13 — T2.1 terminée (PR en attente de fusion).** Catalogue unique (ADR-025, choix de Nicolas : articles comptés et prestations ensemble) : table `catalog_items` (prix HT et prix d'achat en centimes, catégorie de TVA vérifiée contre la table officielle du territoire, archivage au lieu de suppression, 500 fiches actives au plus), historique `stock_movements` en ajout seulement et soldes `stock_levels` tenus par un déclencheur du rôle sans connexion `timbak_stock` (migration 0009, RLS forcée entreprise + `ADMIN`/`SYSTEM`). Quantités en millièmes entiers. Logique pure `movementDeltas`, `sellable`, `stockStatus`, `parseQuantity` dans `packages/shared/src/stock/`, écrite test d'abord. Réserver au-delà du stock permis, affiché en ambre « À commander : N » (choix de Nicolas). Routes dirigeant `/catalog…` (réception, recompte calculé côté serveur sous verrou, historique) ; `reserveStock`/`releaseStock`/`issueStock` prêts pour T2.2/T2.3 sans route. Outil `get_sellable_stock` branché (sans prix, aucune tâche ne l'autorise encore). Écrans « Mon catalogue », fiche, réception et recompte avec bandeau [Annuler] 5 s, historique, reprise des prestations de la Mémoire. Aucune dépendance. Vérifié : `pnpm typecheck` OK, `pnpm test` OK (307), `pnpm test:integration` OK (220, dont isolation A/B des 3 tables, salarié sans accès base et route, historique immuable même pour le propriétaire, réservé jamais négatif, réservations simultanées, 120 mouvements aléatoires = somme de l'historique), `pnpm test:e2e` OK (Desktop 20, Mobile 13), `check-strict` OK. Revue indépendante (agent Opus, Fable indisponible — choix de Nicolas) : aucun point critique ; corrigés avant PR : catégorie de TVA inexistante dans le territoire acceptée et liste qui pouvait afficher un autre taux que celui enregistré, plafond de 500 fiches qui coupait la liste en silence, saisie de stock possible sur un article retiré, reprise de la Mémoire bloquée par un doublon, messages d'erreur peu précis, course rare sur le changement d'unité. Petits points reportés : voir la PR.
* **2026-12-13 — T2.2 étape 1 terminée (PR en attente de fusion).** Devis signés et tamponnés (ADR-026, choix de Nicolas : 2 étapes, accord du client noté en 1 clic, `@cantoo/pdf-lib`). Migration 0010 : 8 tables (clients, devis, lignes, totaux par taux, compteur, PDF, réglages, journal d'audit), RLS forcée entreprise + `ADMIN`/`SYSTEM`, devis signé immuable même pour le propriétaire. Logique pure `packages/shared/src/quotes/` (totaux, acompte, validité, états), test d'abord. Numéro D-AAAA-NNNN sans trou, PDF reproductible en Helvetica, tampon tracé depuis la même mise en page que l'écran, empreinte SHA-256 au journal. Accord → réservation dans un ordre fixe, « À commander » en ambre ; annulation rend le stock ; correction = copie. Écrans Mes devis, brouillon, aperçu, devis signé, réglages. Vérifié : `pnpm typecheck` OK, `pnpm test` OK (401), `pnpm test:integration` OK (255, dont isolation des 8 tables, salarié sans accès, signatures et accords simultanés, croisés sans interblocage), `pnpm test:e2e` OK (Desktop 21, Mobile 14), `check-strict` OK. Revue indépendante (agent Fable) : aucun point critique ; corrigés avant PR : caractères acceptés par l'écran mais refusés par la base, total de ligne affiché à 0, client du devis signé lu dans la fiche actuelle, signature d'un devis modifié depuis l'aperçu, textes longs tronqués ou débordants dans le PDF, verrou en base sur le passage à « Signé », accord hors bornes du stock. Choix de Nicolas (14/12) : « taux changés » sans blocage, le garde-fou du total vu suffit. Petits points reportés : voir la PR.
* **2026-12-14 — T2.2 étape 2 terminée (PR en attente de fusion).** Envoi du devis par email et dictée (ADR-027). Action `QUOTE_EMAIL` (migration 0011) : le PDF signé est relu et son empreinte vérifiée juste avant l'envoi, pièce jointe Brevo, trace `QUOTE_EMAILED` au journal ; modèle d'email fixe sans IA, ajustable ; [Annuler] écarte l'envoi. Dictée au micro (5 min) ou au clavier → brouillon direct (choix de Nicolas) : catalogue sans prix comme seul contexte, transcription en `<untrusted_data>`, prix et TVA posés par le code, lignes inconnues à 0 € en ambre. Aucune dépendance. Vérifié : `pnpm typecheck` OK, `pnpm test` OK (428), `pnpm test:integration` OK (271), `pnpm test:e2e` OK (Desktop 24, Mobile 16), `check-strict` OK. Revue indépendante (agent Fable) : aucun point critique ; corrigés avant PR : devis refusé ou remplacé pendant le délai qui pouvait partir, ancien envoi jamais validé qui bloquait les suivants, nom de client long qui empêchait l'envoi, dictée incomprise qui créait un brouillon vide ; plus : session vérifiée avant la lecture du corps, durée d'enregistrement absente → 400, contrôle d'adresse identique écran/serveur, « Envoyé le » relu jusqu'à 3 fois. Petits points reportés : voir la PR.
* **2026-12-14 — T2.3 étape 1 terminée (PR en attente de fusion).** Factures et avoirs immuables (ADR-028, choix de Nicolas : 2 étapes, avoirs total + partiel, numéro de départ réglable une fois, dates à l'heure du territoire). Migration 0012 (factures, lignes, totaux par taux, compteurs, PDF, réglages, paiements), RLS forcée entreprise + `ADMIN`/`SYSTEM`, document émis immuable même pour le propriétaire. Logique pure `packages/shared/src/invoices/` (totaux, avoirs plafonnés, reste à payer, échéance, mentions, numéro), test d'abord. Numéros F-AAAA-NNNN et A-AAAA-NNNN sans trou, PDF et empreinte SHA-256 au journal, sortie de stock à l'émission (réservation du devis consommée), retour en stock sur avoir, « Corriger » = avoir + copie avec paiement reporté, paiement noté à la main, envoi par email (`INVOICE_EMAIL`). Écrans Mes factures, brouillon, aperçu avec blocages et liens pour les lever, facture émise, avoir, paiement, envoi, réglages ; fiche client particulier/professionnel modifiable. Aucune dépendance. Vérifié : `pnpm typecheck` OK, `pnpm test` OK (476), `pnpm test:integration` OK (330, dont isolation des nouvelles tables, salarié sans accès, émissions simultanées sans trou, immuabilité, verrou du stock sans interblocage), `pnpm test:e2e` OK (Desktop 25, Mobile 17), `check-strict` OK. Revue indépendante (agent Fable) : aucun point critique ; corrigés avant PR : facture possible sans SIRET du vendeur, interblocage possible entre un mouvement de stock et une ligne de devis, boutons revenus avant la réponse du serveur (double paiement possible). Petits points reportés : voir la PR. Mention CIBS confirmée par Nicolas (Légifrance + BOFiP, références dans ADR-028).
