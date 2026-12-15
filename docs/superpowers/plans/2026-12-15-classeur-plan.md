# Classeur & Fiche client — plan de réalisation

> **Pour les agents :** sous-skill requis : superpowers:executing-plans (choix habituel de Nicolas : code par Opus dans la session, revue Fable de toute la branche à la fin). Étapes en cases `- [ ]`.

**But :** une fiche client qui regroupe tout (devis, factures, dossiers, missions, documents signés) avec archivage, une recherche globale depuis l'accueil, et un ZIP mensuel/annuel « Pour mon comptable ».

**Architecture :** lecture à la volée sous RLS (aucune migration), logique pure dans `packages/shared`, ZIP « stockage » maison écrit au fil de l'eau (extension de `store-zip.ts`), écrans partagés `packages/ui`.

**Pile :** Fastify 5, Zod 4, Drizzle/PostgreSQL 16 (RLS forcée), React, Vitest, Playwright.

**Conception :** `docs/superpowers/specs/2026-12-15-classeur-fiche-client-design.md` (§ 10 = réponses à la relecture ; fait foi en cas d'écart).

## Contraintes globales
- Aucune migration, aucune dépendance, aucun fournisseur appelé (pas d'assistant dans cette tranche).
- Toutes les nouvelles routes : `ADMIN_ONLY` ; salarié → 403 ; autre entreprise → 404 ou liste vide ; requêtes **filtrées en plus explicitement** sur `organization_id = app.org_id`.
- Montants en centimes, calculés par le code (`packages/shared`) ; `tabular-nums` à l'écran.
- Export : 300 Mo au plus (refus avant le premier octet) ; un export à la fois par entreprise (429) ; transaction `REPEATABLE READ READ ONLY` ; brouillons et devis jamais inclus ; documents signés non inclus (sauf réponse contraire de Nicolas, question 3) ; dossiers seulement si la case est cochée (question 1).
- Textes : « Mes clients », « Pour mon comptable », « Rien trouvé pour « … ». », « Trop gros pour un seul fichier : exportez mois par mois, ou sans les dossiers administratifs. », « Un export est déjà en cours. » Aucun mot interdit ; le bouton dit « Télécharger », le mot ZIP n'apparaît que dans le nom du fichier.
- Libellé des missions selon le métier (`TRADE_PACK_LABELS`).
- Mobile : fiche, liste et recherche en lecture ; pas d'export.
- ADR-043 ; PROGRESS mis à jour.

## Réponses de Nicolas (15/12 20:12 Réunion) — font foi
- Q1 : case « Joindre les dossiers administratifs » décochée par défaut. Q2 : archivage permis après confirmation listant les en-cours ; **un client archivé ne casse ni ses relances d'impayés ni ses dossiers ouverts** (test, tâche 3/7). Q3 : documents signés jamais dans le ZIP.
- V1 (tâches 5-6) : verrou d'export libéré dans un `finally`, même si le client coupe la connexion ; lecture base et écriture interrompues dès la fermeture HTTP ; 1re passe SHA-256 fichier par fichier, rien d'accumulé.
- V2 (tâche 6) : `Ventes.csv` / `Achats.csv` au même format et avec la même protection anti-formule (`=`, `+`, `-`, `@`) que les CSV existants ; facture reçue hors euro : pas de faux montant en € (ADR-032) ; facture reçue sans fichier : signalée dans `Lisez-moi.pdf`, l'export ne échoue pas.
- V3 (tâches 2-3) : test que `FOLD_FROM` et `FOLD_TO` ont exactement la même longueur (1 pour 1).
- V4 (tâches 3-4-7) : « Mes clients » sans N+1 : résumé (factures à payer, dernière activité) en une requête agrégée (`GET /clients?summary=1`).
- V5 (tâches 2-8) : « Facturé cette année » (année civile au fuseau du territoire) et « Reste à payer » réutilisent les fonctions partagées d'ADR-028/029 ; bouton « Télécharger » sans le mot ZIP.

## Points de vigilance de la revue (tests ajoutés dans les tâches)
1. Recherche avec `%`, `_`, `\` ou apostrophe → traités comme du texte (tâche 3).
2. « F-2026-12 » n'est jamais lu comme un montant ; « 450 » trouve 450,00 € TTC **ou** HT (tâche 2).
3. Empreinte d'une facture émise qui ne correspond plus → absente du ZIP et signalée dans `Lisez-moi.pdf` (tâche 6).
4. Deux noms de fichiers identiques ou contenant `/`, `..`, caractères invisibles → noms sûrs et uniques (tâche 2).
5. Facture émise pendant l'export → absente ou entière, jamais à moitié (instantané, tâche 6).

---

### Tâche 1 : stabiliser le parcours Desktop instable (`parcours.spec.ts:160`)
**Fichiers :** `apps/desktop/e2e/support.ts`.
- [ ] `signupAndLogin` (et toute autre connexion par code dans `support.ts`) pose une adresse propre au test : route `**/auth/**` avec `x-forwarded-for` aléatoire (même forme que `ownAddress` Mobile, extraite en `ownAddress(page)` Desktop).
- [ ] Vérifier que l'API lit bien `x-forwarded-for` en local (sinon le test Mobile ne marcherait pas : même réglage).
- [ ] Preuve : suite Desktop complète lancée **deux fois de suite**, 100 % verte (`CAPTURES_DIR=/tmp/x`). Attendu : 45/45 puis 45/45.
- [ ] Commit `test(e2e): adresse propre par test Desktop (parcours instable)`.

### Tâche 2 : logique pure (`packages/shared/src/classeur/`)
**Fichiers :** créer `search.ts`, `client-totals.ts`, `accountant-plan.ts`, `zip-names.ts` + tests ; modifier `apps/api/src/zip/store-zip.ts` (réexporte `safeZipName`, `uniqueZipNames` depuis shared), `index.ts`.
**Produit :**
- `foldText(s: string): string` — minuscules, accents retirés par table fixe (même table que le `translate` SQL, exportée `FOLD_FROM` / `FOLD_TO`).
- `parseSearchQuery(q: string): { text: string; number: string | null; amountCents: number | null } | null` — `null` si < 2 caractères (1 chiffre accepté) ou > 80 ou caractère de contrôle.
- `clientTotals(docs: ClientInvoiceFact[], payments: PaymentFact[], year: number): { invoicedCents: number; dueCents: number; dueCount: number }`.
- `accountantZipPlan(period: ExportPeriod, facts: AccountantFacts, opts: { withFolders: boolean; microLedger: boolean }): ZipPlanEntry[]` — `ZipPlanEntry = { path: string; source: { kind: "INVOICE_PDF" | "EINVOICE_FILE" | "RECEIVED_FILE" | "RECEIVED_READABLE" | "FOLDER_FILE" | "GENERATED"; id: string }; size: number }`.
- `ExportPeriod = { kind: "MOIS"; month: string } | { kind: "ANNEE"; year: number }` + `exportPeriodRange(p, timeZone)`.
- [ ] Tests d'abord, dont : `parseSearchQuery("450")` → `amountCents 45000` ; `"450,5"` → 45050 ; `"450 €"` → 45000 ; `"F-2026-12"` → `amountCents null`, `number "2026-12"` ; `"1"` accepté (chiffre), `"a"` refusé ; `foldText("Hélène ÇA")` = `"helene ca"` ; `clientTotals` : avoir déduit, acompte + solde comptés une fois, brouillon ignoré, autre année ignorée ; plan : ordre `Lisez-moi.pdf` premier, `Ventes/`, `Achats/`, livre ou analyses, `Dossiers/` seulement si demandé ; annuel non micro = 4 analyses trimestrielles ; noms `a/b`, `..`, doublons → sûrs et uniques ; total de tailles exact.
- [ ] Rouge, puis code, puis vert : `pnpm -s --filter @timbak/shared test`. Build shared.
- [ ] Commit.

### Tâche 3 : lecture en base (`packages/db/src/classeur.ts`)
**Interfaces :** consomme tâche 2. Produit :
- `clientOverview(tx, clientId: string, section?: OverviewSection): Promise<ClientOverviewDto | null>` (5 lignes par section, compteurs ; `section` = liste complète).
- `searchAll(tx, q: ParsedQuery, limit = 20): Promise<SearchResultDto>` (groupes du § 4.4 ; `ILIKE` avec échappement de `%`, `_`, `\` ; `translate(lower(col), FOLD_FROM, FOLD_TO)`).
- `withOrgContext(db, ctx, fn, { readOnly?: boolean })` dans `org-context.ts`.
- Schémas Zod de sortie dans shared (`clientOverviewDtoSchema`, `searchResultDtoSchema`).
- [ ] Tests d'intégration d'abord : fiche avec brouillon, avoir, facture payée en partie, mission, dossier, document signé ; autre entreprise → `null` / rien trouvé (RLS **et** filtre explicite : lancer aussi sous superutilisateur pour prouver le filtre) ; recherche « helene », « 12 », « 450 », `50%`, `l'atelier` ; client archivé trouvé et marqué ; transaction lecture seule refuse un `INSERT`.
- [ ] Rouge → code → vert (`npx vitest run --config vitest.integration.config.ts packages/db/src/classeur.integration.test.ts`). Commit.

### Tâche 4 : routes fiche et recherche
**Fichiers :** `apps/api/src/routes/classeur.ts` (+ enregistrement dans `server.ts`), test d'intégration.
- [ ] `GET /clients/:id/overview[?section=QUOTES|INVOICES|FOLDERS|MISSIONS|DOCUMENTS]`, `GET /search?q=`.
- [ ] Tests : 200 dirigeant ; 403 salarié ; 404 client d'une autre entreprise ; `q` vide / 81 caractères / caractère de contrôle → 400 ; ≤ 20 résultats.
- [ ] Commit.

### Tâche 5 : ZIP au fil de l'eau (`apps/api/src/zip/store-zip.ts`)
**Produit :** `streamZip(entries: AsyncIterable<ZipEntry>, out: Writable, timeZone: string): Promise<void>` — en-tête local, octets, puis répertoire central à la fin ; `storeZip` inchangé (réécrit sur la même mécanique interne).
- [ ] Tests d'abord : octets de `streamZip` = octets de `storeZip` pour les mêmes entrées ; archive relue par `unzip -t` (présent ici) ; total > `MAX_TOTAL` → erreur avant écriture ; erreur de lecture au milieu → flux détruit (pas de ZIP tronqué présenté comme bon).
- [ ] Commit.

### Tâche 6 : export comptable (`packages/db/src/accountant-export.ts` + route)
**Interfaces :** consomme tâches 2, 3 (`readOnly`), 5. Produit `accountantFacts(tx, period, { withFolders })`, `readPlanFile(tx, source)`, route `GET /exports/accountant.zip?month=YYYY-MM|year=YYYY[&folders=1]`, `accountantReadmePdf(...)` dans `apps/api/src/pdf/`.
- [ ] Tests d'intégration d'abord : ZIP mensuel micro (livre de l'année) ; ZIP annuel non micro (4 analyses, 4 `Frais`) ; facture partie par la plateforme → 2 fichiers ; facture reçue sans date de facture → date de réception ; `REFUSEE` exclue ; brouillon et devis absents ; empreinte altérée en base → absente + ligne dans le lisez-moi ; dossiers seulement avec `folders=1` ; période vide → seulement `Lisez-moi.pdf` ; 300 Mo dépassés (plafond injecté bas dans le test) → 413 `TROP_GROS` sans octet écrit ; 2 exports simultanés → 429 ; salarié 403 ; autre entreprise : aucune de ses pièces ; en-têtes `application/zip`, `no-store`, `nosniff`, nom assaini.
- [ ] Rouge → code → vert. Commit.

### Tâche 7 : écrans Mes clients, fiche client, recherche
**Fichiers :** `packages/ui/src/screens/clients/MesClients.tsx`, `FicheClient.tsx`, `clients-text.ts` (+ test), `packages/ui/src/screens/Recherche.tsx`, `Accueil.tsx`, `App.tsx`, `api/client.ts` (`clientOverview`, `search`, `exportAccountant`).
- [ ] Accueil dirigeant : champ « Chercher un client, une facture, un montant… » + boutons « Mes clients » et (Desktop) « Pour mon comptable ».
- [ ] Fiche : maquette § 4.3 ; [Nouveau devis] principal ; « Archiver ce client » avec confirmation listant ce qui reste (selon réponse question 2) ; client archivé : bandeau + [Ressortir ce client].
- [ ] Recherche : 300 ms après la frappe, groupes, « Rien trouvé pour « xyz ». ».
- [ ] Listes de choix (nouveau devis, facture, dossier, mission, document) : vérifier qu'aucune ne propose un client archivé ; test unitaire si un filtre manque.
- [ ] `clients-text.test.ts` d'abord (libellés, pluriels, montant). Commit.

### Tâche 8 : écran « Pour mon comptable »
**Fichiers :** `packages/ui/src/screens/export/PourMonComptable.tsx`, `App.tsx`, `client.ts`.
- [ ] Mois / année, case dossiers (selon question 1), [Télécharger] principal, aide repliée ; téléchargement `blob` 300 s ; messages 413 / 429 ; absent sur téléphone.
- [ ] Commit.

### Tâche 9 : vérification réelle, documents
- [ ] e2e Desktop `classeur.spec.ts` : recherche par nom accentué, par numéro, par montant ; fiche → facture → retour ; archiver puis ressortir ; export mensuel téléchargé et relu (`unzip -l`) ; captures `desktop-01-accueil-recherche`, `desktop-02-fiche-client`, `desktop-03-pour-mon-comptable` → `/mnt/project-files/captures/Classeur/`.
- [ ] e2e Mobile : fiche et recherche, pas de bouton d'export.
- [ ] Console sans erreur ; `pnpm typecheck`, `bash scripts/check-strict.sh`, `pnpm test`, `pnpm test:integration`, suites Desktop et Mobile complètes (Desktop 100 % d'un coup).
- [ ] ADR-043 (lecture à la volée, ZIP au fil de l'eau, 300 Mo, contenu de l'export, réponses de Nicolas) ; PROGRESS ; copies `/mnt/project-files/`.
- [ ] Revue Fable de toute la branche, corrections avec test rouge puis vert, PR assignée à Nicolas ; attendre son accord avant fusion (merge commit).
