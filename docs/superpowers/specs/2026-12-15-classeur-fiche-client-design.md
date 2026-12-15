# Classeur & Fiche client — conception

- **Date :** 2026-12-15
- **Demandée par :** Nicolas (14/12, confirmée le 15/12 après la fusion de T3.3)
- **Statut :** à valider avant tout code
- **Futur ADR :** ADR-043. **Migration :** aucune prévue (voir § 7).

## 1. Intention

Le dirigeant doit pouvoir **tout retrouver en 3 secondes** et **tout donner à son comptable en 1 clic**, sans fouiller écran par écran. Aujourd'hui, chaque sorte de document a son écran (devis, factures, factures reçues, dossiers, missions, documents signés) ; rien ne les relie par client, rien ne cherche partout à la fois, et l'export pour le comptable est éparpillé (livre des recettes, analyse, frais, ZIP d'un dossier).

Cette tranche ajoute **trois choses, en lecture seule** (plus l'archivage du client, réversible) :

1. **La fiche client** : un seul écran qui montre tout ce qui concerne un client.
2. **La recherche** depuis l'accueil : un nom, un numéro ou un montant, et on tombe sur la bonne pièce.
3. **L'export pour le comptable** : un ZIP du mois ou de l'année, rangé en dossiers.

### Objectifs
- Retrouver une pièce sans savoir dans quel écran elle est.
- Voir d'un coup ce qu'un client a signé, payé, doit encore, et ce qui est en cours chez lui.
- Envoyer au comptable un dossier propre, toujours rangé pareil, sans jargon.

### Non-objectifs
- Aucune modification de pièce depuis la fiche ou la recherche : on **ouvre** l'écran existant de la pièce (devis, facture, dossier, mission, document signé), qui garde ses propres actions.
- Pas d'envoi automatique au comptable (pas d'email au comptable dans cette tranche : le dirigeant télécharge le ZIP). Un envoi par email validé pourra venir plus tard (niveau 2).
- Pas d'effacement RGPD d'un client (anonymisation, DECISIONS ligne 100) : tranche à part.
- Pas de recherche dans le contenu des PDF ni dans les vocaux.

### Ce qui serait un échec même si « ça marche »
- Un salarié (`FIELD`) qui voit un montant ou un client par la recherche.
- Un ZIP qui contient une pièce d'une autre entreprise, une version brouillon, ou un fichier différent de celui envoyé au client.
- Un client archivé dont les factures disparaissent de l'export ou de la recherche.
- Un export d'un an qui fait tomber le serveur faute de mémoire.

## 2. Ce qui existe déjà (constaté dans le code le 15/12)

- `clients` a déjà `archived_at` ; les routes `POST /clients/:id/archive` et `/restore` existent, ainsi que `GET /clients?archived=1`. **Aucun écran** ne les utilise (« écran d'archivage client reporté »).
- Les pièces gardent leurs fichiers : `quote_documents` (PDF du devis signé), `invoice_documents` (PDF de chaque facture, acompte, avoir émis, empreinte SHA-256), `einvoice_outgoing_files` (fichier officiel rendu par la plateforme pour une facture déposée), `received_invoice_files` (facture fournisseur reçue : original PDF ou XML, et version lisible), `folder_files` (dossiers), `external_document_versions/files` (documents signés).
- Exports déjà écrits côté serveur : livre des recettes PDF/CSV par **année** (`/micro/receipts/export.*`, micro seulement), analyse d'activité PDF/CSV par **mois ou trimestre** (`/analytics/export.*`), frais CSV par période (`/analytics/export-frais.csv`), ZIP d'un dossier (`/folders/:id/zip`, `store-zip.ts`, `zip-plan.ts`, `folder-summary.ts`).
- Liens vers le client : `quotes.client_id`, `invoices.client_id`, `folders.client_id`, `missions.client_id`, `external_documents.client_id`.
- Accueil : 3 cartes au plus, puis une liste de boutons (Mon équipe, Mes missions, Mes devis, Mes factures…). Pas de « Mes clients ».

## 3. Approches envisagées

**A. Lecture à la volée, sans nouvelle table (retenue).** La fiche, la recherche et l'export lisent les tables existantes au moment de la demande, sous l'isolation actuelle (`withOrgContext`, RLS forcée, dirigeant seul). Pour un artisan ou une TPE, les volumes restent petits (quelques milliers de pièces) : des requêtes simples suffisent. Aucune migration, aucune nouvelle politique d'isolation à faire valider.

**B. Index de recherche dédié (table `search_index` alimentée par déclencheurs).** Plus rapide à très grand volume, mais une table de plus avec sa RLS, des déclencheurs sur 6 tables, une migration sensible, pour un gain invisible à notre échelle. Écartée (YAGNI).

**C. Export préparé en tâche de fond (BullMQ) puis téléchargé.** Utile si l'export dépassait la minute ; il faut alors stocker le ZIP, le purger, prévenir le dirigeant. Écartée pour la V1 : un export **diffusé au fil de l'eau** (§ 5.4) tient en quelques secondes et ne garde rien.

## 4. Ce que voit le dirigeant

### 4.1 Accueil
- En haut de la liste des boutons, sous les cartes : un champ **« Chercher un client, un numéro, un montant »** (16 px, cible 48 px). Rien d'autre ne bouge sur l'accueil.
- Nouveau bouton secondaire **« Mes clients »** (à côté de « Mes devis »).
- Nouveau bouton secondaire **« Pour mon comptable »** (export), ordinateur seulement (masqué sur téléphone, comme les autres téléchargements).

### 4.2 Mes clients
- Liste des clients actifs, triée par activité la plus récente (dernière pièce), avec pour chacun une ligne courte : `Mme Payet · 2 factures à payer` ou `M. Hoarau · rien en cours`.
- Lien discret « Clients archivés » en bas ; même liste, chaque client avec [Ressortir].
- Un seul bouton principal : **[Nouveau client]** (réutilise la saisie rapide existante).

### 4.3 Fiche client
```
Mme Payet                                  [Modifier]
payet@exemple.fr · 06 12 34 56 78 · 12 chemin des Hauts, 69002 Lyon

Facturé cette année   1 890,00 €     Reste à payer   450,00 €
                       (TTC, avoirs déduits)          (2 factures)

Devis (3)          D-2026-0004 · Accepté · 1 200,00 € · 12/11      ›
                   …
Factures (4)       F-2026-0012 · À payer · 450,00 € · éch. 20/12   ›
                   …
Dossiers (1)       Dossier de pose · À vérifier                     ›
Chantiers (2)      Pose radiateur · Terminé · 03/12                 ›
Documents signés   Contrat d'entretien · signé le 02/12             ›

[Nouveau devis]                 ← bouton principal
Archiver ce client              ← lien discret, avec confirmation
```
- Chaque section : 5 dernières lignes + « Tout voir (12) » qui déplie ; section vide = absente (pas de « 0 devis »).
- Une ligne ouvre l'écran existant de la pièce ; « Retour » ramène à la fiche.
- « Facturé cette année » et « Reste à payer » : calculés par le code (`packages/shared`), en centimes, à partir des montants figés des pièces émises et des paiements notés (mêmes règles que « Mes factures » et l'analyse d'activité ; jamais de calcul par l'assistant).
- Libellé des missions selon le métier (Chantiers, Interventions, Commandes, Dossiers), comme partout.
- **Archiver** : confirmation « Mme Payet ne sera plus proposée dans les nouveaux devis, factures, dossiers et missions. Tout ce qui existe est gardé, et vous pouvez la ressortir à tout moment. » S'il reste quelque chose en cours, la confirmation le liste (« Il reste : 1 facture à payer, 1 dossier ouvert ») — **voir question 2**.
- Client archivé : bandeau neutre « Client archivé » + [Ressortir ce client] en principal ; [Nouveau devis] absent.

### 4.4 Recherche
- Résultats dès 2 caractères (ou 1 chiffre), 300 ms après la frappe, 20 au plus, groupés : Clients, Devis, Factures, Factures reçues, Dossiers, Chantiers (libellé métier), Documents signés.
- Une ligne : ce qui a été trouvé en gras + 1 détail (`F-2026-0012 · Mme Payet · 450,00 €`).
- **Ce qui est cherché :**
  - texte : nom du client, nom du fournisseur (facture reçue), titre du dossier, de la mission, du document signé — sans tenir compte des majuscules ni des accents (« helene » trouve « Hélène ») ;
  - numéro : numéro de devis, de facture ou d'avoir (« 12 », « F-2026-0012 », « 2026-0012 »), numéro de facture fournisseur ;
  - montant : si la saisie ressemble à un montant (`450`, `450,00`, `450.5`, `450 €`), on cherche les pièces dont le **TTC ou le HT** vaut exactement ce montant au centime (`450` = 450,00 €).
- Clients archivés inclus, marqués « archivé ».
- Rien trouvé : « Rien trouvé pour « xyz ». » Pas d'erreur rouge.
- Salarié : pas de champ de recherche ; la route refuse (403).

### 4.5 Pour mon comptable (export)
```
Pour mon comptable

Période    ( ) Un mois  [décembre 2026 ▾]
           ( ) Une année [2026 ▾]

[ ] Joindre les dossiers administratifs des clients        ← question 1

[Télécharger le ZIP]                                       ← principal
Ce que contient le ZIP : vos ventes, vos achats, …         (aide repliée)
```
ZIP nommé `Timbak - <Raison sociale> - 2026-12.zip` (ou `- 2026.zip`) :
```
Lisez-moi.pdf                 ← ce que contient le ZIP, période, entreprise, SIRET, nombre de pièces
Ventes/
  F-2026-0012.pdf             ← factures, acomptes, avoirs émis sur la période (date d'émission)
  F-2026-0012 - fichier de la plateforme.pdf|.xml   ← si la facture est partie par la plateforme
  Ventes.csv                  ← une ligne par pièce : numéro, date, client, HT, TVA, TTC, type
Achats/
  2026-12-03 - Point P - FA123.pdf   ← factures fournisseurs reçues (date de la facture)
  Achats.csv
  Frais.csv                   ← registre « Mes frais » de la période (export existant)
Livre des recettes.pdf / .csv ← micro-entrepreneur seulement (encaissements de la période)
Analyse d'activité.pdf / .csv ← entreprise non micro : ventes et encaissements de la période
Dossiers/                     ← seulement si la case est cochée (question 1)
  Dossier de pose - Mme Payet/ …   ← même contenu que « Télécharger le dossier »
```
- Rien sur la période : le bouton reste actif et le ZIP ne contient que `Lisez-moi.pdf` (« Aucune pièce sur décembre 2026 »). Pas d'erreur.
- **Brouillons jamais inclus.** Devis non inclus (pas une pièce comptable). Documents signés non inclus (pas une pièce comptable ; à confirmer, question 3).
- Les fichiers sont **ceux gardés tels quels** (octets identiques, empreinte vérifiée à la lecture pour les factures émises ; si l'empreinte ne correspond plus, la pièce est remplacée par une ligne d'alerte dans `Lisez-moi.pdf` au lieu d'un fichier faux).

## 5. Règles et choix techniques

### 5.1 Rôles et isolation
- Toutes les nouvelles routes : dirigeant seul (`ADMIN_ONLY`), lecture sous `withOrgContext` (RLS forcée). Salarié : 403. Autre entreprise : rien (404 ou liste vide).
- Requêtes de recherche et d'export **filtrées en plus explicitement** sur l'entreprise (leçon de T3.3 : un script lancé en superutilisateur ne doit pas déborder).
- Aucune donnée ne sort vers un fournisseur : pas d'assistant dans cette tranche.

### 5.2 Routes (nouvelles)
- `GET /clients/:id/overview` → fiche (en-tête, totaux, sections avec 5 lignes + compteurs). `GET /clients/:id/overview?section=INVOICES` → section complète.
- `GET /search?q=` → résultats groupés (20 au plus). `q` : 1 à 80 caractères, sans caractère de contrôle.
- `GET /exports/accountant.zip?month=2026-12` ou `?year=2026`, `&folders=1` facultatif. En-têtes : `application/zip`, `no-store`, `nosniff`, `Content-Disposition` assaini (comme `/folders/:id/zip`).
- Archiver / ressortir : routes existantes, réutilisées.

### 5.3 Logique pure (`packages/shared`, tests d'abord)
- `parseSearchQuery(q)` → `{ text, number?, amountCents? }` (montant reconnu seulement si la saisie n'a que chiffres, espaces, une virgule ou un point, et facultativement `€` ; 2 décimales au plus ; jamais de montant deviné dans « F-2026-12 »).
- `foldText(s)` : minuscules sans accents (table fixe), même règle côté SQL (`translate`) pour la comparaison.
- `clientTotals(invoices, payments, year)` → `{ invoicedCents, dueCents, dueCount }` (avoirs déduits, acomptes et soldes comptés une seule fois — mêmes règles que « Mes factures »).
- `accountantZipPlan(period, facts, withFolders)` → liste ordonnée des entrées (chemin, source, identifiant) ; noms passés par `safeZipName` + `uniqueZipNames` (T3.3), et chemins de dossier assainis de la même façon (aucun `/` venu d'un nom).
- Période : mois ou année civile, dates locales du territoire (La Réunion, métropole…), comme les relances.

### 5.4 Export sans tout charger en mémoire
- `store-zip.ts` évolue : en plus de `storeZip(entries)` (inchangé pour les dossiers), une écriture **au fil de l'eau** : chaque fichier est lu en base, son CRC calculé, son en-tête puis ses octets envoyés dans la réponse, puis on passe au suivant ; le répertoire central est écrit à la fin. Mémoire ≈ le plus gros fichier (10 Mo), pas la somme.
- Garde-fou de taille : si le total prévu dépasse **300 Mo** (§ 10.1) (calculé d'abord avec les tailles en base), refus clair : « Trop gros pour un seul fichier : exportez mois par mois. » (ZIP sans ZIP64 : 4 Go au plus de toute façon.)
- Une seule exportation à la fois par entreprise (verrou court en mémoire de processus, sinon 429 « Un export est déjà en cours »).
- Lecture dans une transaction en lecture seule, isolation « instantané » : une facture émise pendant l'export n'apparaît pas à moitié.

### 5.5 Archivage du client
- Archivé = absent des listes de choix (nouveau devis, facture, dossier, mission, document), présent partout ailleurs (fiche, recherche, export, pièces existantes). Les listes de choix existantes filtrent déjà sur `archived=0` : à vérifier écran par écran.
- Réversible à tout moment ; pas de journal d'audit (comme aujourd'hui côté API).

### 5.6 Mobile
- Fiche client, Mes clients et recherche : oui (lecture, mêmes écrans partagés).
- Export comptable : non (téléchargements coupés sur téléphone).

## 6. Hors périmètre, mais à faire en tête de tranche
- **Parcours Desktop instable (`parcours.spec.ts:160`)** — demande de Nicolas. Cause trouvée le 15/12 : le test se connecte depuis le navigateur sans adresse propre ; quand toute la suite tourne, il hérite du plafond de 10 codes par adresse et par quart d'heure (« Trop d'essais. Réessayez dans un quart d'heure. » visible dans la capture d'échec). Correctif : `signupAndLogin` du Desktop donne une adresse propre à chaque test (comme `ownAddress` sur Mobile), et le test d'échec le prouve en rejouant la suite complète deux fois de suite sans échec.

## 7. Migration
Aucune : pas de nouvelle table ni colonne ; les recherches portent sur des colonnes existantes. Si la recherche se révélait lente en réel (plus de 300 ms à 5 000 pièces dans les tests de charge du plan), un index d'expression pourrait venir en migration 0029, après accord.

## 8. Questions pour Nicolas
1. **Dossiers administratifs dans l'export comptable.** Ils contiennent des pièces personnelles des clients (avis d'imposition, RIB, photos), qui ne servent pas au comptable. **Ma recommandation : une case « Joindre les dossiers administratifs », décochée par défaut.** Autre choix : toujours les inclure, comme dans ta demande initiale (`Dossiers/`).
2. **Archiver un client qui a encore quelque chose en cours** (facture à payer, devis signé non accepté, dossier ou mission ouverts). **Ma recommandation : permis, après une confirmation qui liste ce qui reste** (l'archivage ne touche à rien et se défait). Autre choix : refusé tant qu'il reste une facture à payer.
3. **Documents signés (contrats, attestations) dans l'export comptable.** **Ma recommandation : non** (pas des pièces comptables ; ils restent dans la fiche client et la recherche). Autre choix : un dossier `Documents signés/` sur la période.

## 9. Mes choix (à vérifier en lisant)
- Lecture à la volée, sans migration (approche A).
- Montant cherché = TTC **ou** HT exact au centime ; pas de fourchette.
- Période des ventes = date d'émission ; des achats = date de la facture fournisseur ; livre des recettes = date d'encaissement (comme le livre).
- Fichier de la plateforme ajouté à côté du PDF quand la facture est partie par la plateforme (c'est l'original légal) ; le PDF envoyé au client reste là pour la lecture.
- Lisez-moi en PDF (pas de texte brut) pour que le comptable l'ouvre partout.
- 300 Mo maximum par export (téléchargement en mémoire, § 10.1) ; un export à la fois par entreprise.
- Section vide de la fiche = absente.

## 10. Réponses à la relecture (relecteur neuf, Fable)
Points tranchés par moi (à vérifier en lisant) ; les 3 questions du § 8 restent à Nicolas.

1. **Arrivée du ZIP sur l'ordinateur.** L'application télécharge comme aujourd'hui (`blob` avec jeton, comme « Télécharger le dossier ») : pas de plugin Tauri, pas de lien sans jeton (aucune dépendance, rien de neuf côté connexion). Conséquence : **plafond ramené de 1 Go à 300 Mo** par export (vérifié avant d'écrire la première octet, d'après les tailles en base), délai d'attente 300 s pour cette seule route. Au-delà : « Trop gros pour un seul fichier : exportez mois par mois, ou sans les dossiers administratifs. » Le serveur écrit quand même au fil de l'eau (mémoire serveur ≈ le plus gros fichier). À 300 Mo, une année de 2 000 factures (~50 Ko) et 1 000 factures reçues tient largement.
2. **Périodes des documents existants : on assemble l'existant, aucune logique d'argent modifiée.**
   - Micro-entrepreneur : `Livre des recettes <année>.pdf/.csv` = le livre de l'année entière tel qu'il existe (`listLedger`), y compris dans un ZIP mensuel (le comptable y lit le mois ; aucun nouveau rendu d'un document légal).
   - Non micro : ZIP mensuel = `Analyse d'activité 2026-12` + `Frais.csv` du mois ; ZIP annuel = les **4 trimestres** (`Analyse d'activité 2026-T1…T4`, `Frais 2026-T1…T4.csv`). Pas de nouveau type de période.
   - `Frais.csv` existe aussi pour le micro-entrepreneur (même règle mois / trimestres) si « Mes frais » est utilisé ; absent s'il est vide.
3. **Dossiers dans `Dossiers/`** (si la case est cochée) : les dossiers **ouverts pendant la période, ou ayant reçu un fichier pendant la période**, rangés compris. Fichiers mis de côté exclus (comme « Télécharger le dossier »).
4. **`Achats/`** : factures reçues de la période selon la date de facture, **repli sur la date de réception** si elle manque ; `REFUSEE` exclues ; `ANCIENNE` incluses (c'est une vraie facture, seulement déjà payée avant Timbak). Fichier reçu tel quel (original) ; s'il n'est pas un PDF et qu'une version lisible existe, elle est ajoutée à côté (`… - lisible.pdf`). `Achats.csv` liste toutes les factures reçues de la période, avec ou sans fichier.
5. **Fiche et recherche.**
   - Fiche : **toutes** les pièces du client, brouillons compris (marqués « Brouillon », sans numéro), refusées, remplacées, annulées et rangées comprises, avec leur état ; ordre : plus récentes d'abord. Compteurs = tout.
   - Recherche par nom : renvoie le **client** (et ses dossiers / missions / documents dont le titre contient le mot) ; les devis et factures sont trouvés par **numéro ou montant**, pas par le nom du client (sinon 20 résultats d'un même client noient le reste). Le nom comparé est le nom **actuel** du client ; le détail affiché d'une facture garde le nom figé sur la pièce.
   - Brouillons trouvés par montant, marqués « Brouillon ».
6. **Écarts avec le code.**
   - `safeZipName` / `uniqueZipNames` passent de `apps/api/src/zip/store-zip.ts` à `packages/shared` (logique pure), réexportés par l'API.
   - `withOrgContext` reçoit une option `{ readOnly: true }` → `REPEATABLE READ READ ONLY` (instantané) ; aucune politique touchée.
   - Empreintes vérifiées dans une **première passe** (lecture des octets, calcul SHA-256) avant d'écrire le ZIP ; `Lisez-moi.pdf` reste le premier fichier et liste les écarts.
   - Fichier de la plateforme : seulement l'envoi au statut déposé ; extension tirée des premiers octets (`%PDF` → `.pdf`, `<` → `.xml`).
