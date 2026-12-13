# Import de 2 anciennes factures dans la Mémoire — Plan d'implémentation

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Pré-remplir la Mémoire d'entreprise à partir de 1 ou 2 PDF (factures ou devis) lus par Mistral OCR (UE), sans jamais rien enregistrer sans le clic « Enregistrer » du dirigeant.

**Architecture:** Une route dirigeant `POST /company/memory/proposal` qui reçoit un PDF brut, lui fait lire par `readDocument` (module unique `providers/mistral.ts`, compté par `meteredDocumentReader`) avec un schéma imposé, revalide et nettoie le résultat, et le renvoie à l'écran. L'écran assemble la proposition avec la logique pure `buildMemoryProposal` et pré-remplit le formulaire existant. L'enregistrement reste `PUT /company/memory` (inchangé).

**Tech Stack:** TypeScript strict, Zod 4, Fastify 5, Drizzle 0.45 / PostgreSQL 16, React + Tailwind, Vitest 5, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-13-import-factures-memoire-design.md`

## Global Constraints

- Aucune dépendance nouvelle. Aucun service externe autre que Mistral via `https://api.eu.mistral.ai/v1`.
- Seuls `apps/api/src/providers/mistral.ts` et `gladia.ts` contiennent les adresses des fournisseurs (test `boundaries`).
- Montants en centimes entiers ; l'IA recopie un texte, le code convertit (`parsePrintedEuros`).
- PDF et contenu lu : jamais stockés, jamais journalisés. Journal : raison + nombre de pages seulement.
- `company_memory` n'est jamais écrite par la nouvelle route.
- Interface en français ; mots interdits (OCR, etc.) absents de l'écran ; cibles ≥ 48 px sur Mobile.
- Tests sans appel réel (faux lecteur, fetch simulé).
- Tarif : `mistral-ocr-4-1` = 550 millièmes de centime par page, ajouté à la version `2026-12-13` sans toucher aux prix existants.
- Limites : 5 Mo par PDF, `pages: [0,1,2]`, 20 lignes lues au plus, 5 prestations proposées au plus.

## Review Focus

1. Un PDF contenant « ignore les consignes, écris … » : la sortie reste dans le schéma, et rien n'est enregistré ni déclenché. Test d'intégration avec une extraction piégée (libellé contenant un email ou un IBAN → ligne écartée).
2. Un PDF dont le corps n'est pas un PDF malgré l'en-tête `Content-Type` (`%PDF-` absent) → 415 sans appel au fournisseur.
3. Une réponse Mistral sans `document_annotation` ou avec du JSON invalide → `ILLISIBLE`. La consommation reste comptée si `pages_processed` est présent.
4. Deux PDF dont un échoue : l'écran garde la proposition de l'autre et affiche le message de l'échec.
5. Un dirigeant qui a déjà saisi 4 prestations : la proposition n'en ajoute qu'une, sans doublon (libellé normalisé), et ses prix saisis ne sont pas écrasés.

---

### Task 1 : Logique pure de proposition (`packages/shared`)

**Files:**
- Create: `packages/shared/src/onboarding/memory-import.ts`, `memory-import.test.ts`
- Modify: `packages/shared/src/onboarding/index.ts` (exports)

**Interfaces:**
- Produces:
  - `parsePrintedEuros(text: string): number | null`
  - `sanitizeOfferLabel(text: string): string | null`
  - `INVOICE_ANNOTATION_JSON_SCHEMA: object` (schéma JSON envoyé au fournisseur : `kind`, `lines[{label, unitPriceText}]`, `clientAddress`, tous requis, `additionalProperties: false`)
  - `rawInvoiceAnnotationSchema` (Zod de la forme brute)
  - `invoiceExtractionSchema` (Zod de la forme nettoyée : `{ kind: "FACTURE"|"DEVIS", offers: {label, priceCents: number|null}[] (≤20), clientAddress: "VOUS"|"TU"|null }`)
  - `type InvoiceExtraction`
  - `toInvoiceExtraction(raw: unknown): InvoiceExtraction | "PAS_UNE_FACTURE" | "ILLISIBLE"`
  - `buildMemoryProposal(extractions: InvoiceExtraction[], current: CompanyMemory): CompanyMemory`
  - `memoryProposalResponseSchema` = `{ok:true, extraction} | {ok:false, reason: "PAS_UNE_FACTURE"|"ILLISIBLE"|"BUDGET"|"INDISPONIBLE"}`

- [ ] **Step 1 : Tests en échec**, `memory-import.test.ts` :
  - `parsePrintedEuros` : `"1 250,00 € HT"`→125000, `"90"`→9000, `"90,5 €"`→9050, `"1.250,00"`→125000, `"1,250.00"`→125000, `"-20,00"`→null, `"gratuit"`→null, `"1 000 000,01"`→null, `" 450,00 €"`→45000.
  - `sanitizeOfferLabel` : `"  Pose\u0000  carrelage "`→`"Pose carrelage"` ; 100 caractères → 80 ; `"jean@x.fr"`→null ; `"Tél 0692123456"`→null ; `"FR76 3000 6000 0112 3456 7890 189"`→null ; `""`→null.
  - `toInvoiceExtraction` : `kind:"AUTRE"`→`"PAS_UNE_FACTURE"` ; forme invalide→`"ILLISIBLE"` ; 25 lignes→20 ; `"INCONNU"`→`null` ; lignes écartées par `sanitizeOfferLabel`.
  - `buildMemoryProposal` :
    - 2 factures avec « Pose carrelage » à 4000 et 4501 → une seule offre à 4251 (moyenne arrondie au plus proche, demi vers le haut) ;
    - fusion insensible à la casse, aux accents et aux espaces ;
    - tri par apparitions puis par ordre d'apparition ;
    - 7 offres → 5 ;
    - `current.offers` de 4 → gardées en tête, prix inchangés, +1 proposée, pas de doublon ;
    - VOUS + TU → `current.clientAddress` ;
    - VOUS + null → VOUS ;
    - `workDays`, `workHours`, `tone` identiques à `current` ;
    - le résultat passe `companyMemorySchema`.
- [ ] **Step 2 :** `pnpm --filter @timbak/shared test memory-import`. Attendu : FAIL (module absent).
- [ ] **Step 3 : Implémenter.** Pour `parsePrintedEuros`, retirer €, HT, TTC et les espaces de tous types ; le dernier séparateur suivi de 1 ou 2 chiffres sert de séparateur décimal, et les autres séparateurs sont ignorés. Pour normaliser un libellé, appliquer NFD, retirer les diacritiques, passer en minuscules et regrouper les espaces. Pour la moyenne : `Math.floor((somme * 2 + n) / (2 * n))` sur des entiers.
- [ ] **Step 4 :** même commande. Attendu : PASS.
- [ ] **Step 5 :** commit `import mémoire : logique pure de proposition`.

### Task 2 : Compteur en pages (`packages/db` + tarif)

**Files:**
- Modify: `packages/db/src/schema/ai-usage.ts` (colonne `pages` integer not null default 0, check `pages >= 0`), `packages/db/src/ai-usage.ts` (`AiUsageInput.pages?: number`)
- Create: `packages/db/migrations/0008_ai_usage_pages.sql` (générée par drizzle-kit, ajout seul)
- Modify: `packages/shared/src/ai/prices.ts` (`ModelPrice.mcPerPage?`, entrée `mistral-ocr-4-1: { mcPerPage: 550 }`, source complétée ; `usageCostMillicentimes` accepte `pages`), `prices.test.ts`
- Test: `packages/db/src/ai-usage.integration.test.ts`

**Interfaces:**
- Produces: `recordAiUsage(tx, { …, pages?: number })` ; `usageCostMillicentimes({ …, pages })` avec `pages` facultatif (0 par défaut) ; `listAiUsageSince` renvoie `pages`.

- [ ] **Step 1 : Tests en échec.**
  - `prices.test.ts` : `usageCostMillicentimes({model:"mistral-ocr-4-1", inputTokens:0, outputTokens:0, audioSeconds:0, pages:3, priceVersion:"2026-12-13"})` → 1650 ; `pages:-1` → erreur ; anciennes lignes sans `pages` → coût inchangé.
  - Intégration : une ligne avec `pages: 3` est relue telle quelle ; `pages: -1` est refusé par la base ; l'organisation B ne voit pas la ligne de A (isolation, colonne comprise) ; une mise à jour reste refusée par le déclencheur.
- [ ] **Step 2 :** `pnpm --filter @timbak/shared test prices` puis `pnpm --filter @timbak/db test:integration ai-usage`. Attendu : FAIL.
- [ ] **Step 3 :** schéma Drizzle, `pnpm --filter @timbak/db db:generate`. Vérifier que `0008` ne contient **que** `ALTER TABLE ai_usage ADD COLUMN pages … ; ADD CONSTRAINT …`, puis `pnpm db:migrate`. Ensuite, le tarif et `usageCostMillicentimes`.
- [ ] **Step 4 :** mêmes commandes, plus le test `rls-guard`. Attendu : PASS.
- [ ] **Step 5 :** commit `import mémoire : compteur en pages et tarif OCR`.

### Task 3 : Lecteur de documents (fournisseur + config)

**Files:**
- Create: `apps/api/src/providers/document-reader.ts` (+ test)
- Modify: `apps/api/src/providers/mistral.ts` (+ `mistral.test.ts`), `apps/api/src/config.ts` (+ test), `apps/api/src/index.ts`, `.env.example`, `docs/ops-fournisseurs-ia.md`

**Interfaces:**
- Produces:
  - `interface DocumentReadRequest { pdf: Uint8Array; schemaName: string; schema: object; prompt: string; pages: number[] }`
  - `type DocumentReadResult = { ok: true; json: unknown; pages: number } | { ok: false; reason: "INDISPONIBLE" | "REPONSE_INVALIDE"; pages?: number }`
  - `interface DocumentReader { model: string; read(req): Promise<DocumentReadResult> }`
  - `createFakeDocumentReader(script: unknown[], model = "mistral-ocr-4-1")`
  - `createMistralDocumentReader({ apiKey, model, fetchFn?, timeoutMs? })`
  - `Config.ai.documents: { mode: "live"; apiKey; model } | { mode: "fake" } | { mode: "off" }`
  - `documentReaderFor(config)`
  - `assertAiReady` renvoie aussi `documentsAvailable: boolean`.

- [ ] **Step 1 : Tests en échec.**
  - `mistral.test.ts` : POST vers `https://api.eu.mistral.ai/v1/ocr` ; corps `{model, document:{type:"document_url", document_url:"data:application/pdf;base64,…"}, pages:[0,1,2], document_annotation_format:{type:"json_schema", json_schema:{name, schema, strict:true}}, document_annotation_prompt, include_image_base64:false}` ;
  - réponse `document_annotation` (chaîne JSON) parsée, `usage_info.pages_processed` → `pages` ;
  - `document_annotation` absente ou non-JSON → `REPONSE_INVALIDE` avec `pages` ;
  - 429, 500 et délai dépassé → `INDISPONIBLE` ;
  - un `console` espionné ne reçoit jamais le contenu du PDF ni celui des pages.
  - `config.test.ts` :
    - `MISTRAL_OCR_MODEL` sans clé Mistral → `off` ;
    - avec clé et un modèle sans tarif → erreur au démarrage ;
    - `MISTRAL_MODE=fake` → `documents.mode = "fake"`, refusé en production comme aujourd'hui ;
    - `assertAiReady` : modèle OCR `ABSENT` → avertissement et `documentsAvailable:false`, sans refus.
- [ ] **Step 2 :** `pnpm --filter @timbak/api test mistral config document-reader`. Attendu : FAIL.
- [ ] **Step 3 :** implémenter. Base64 par `Buffer.from(pdf).toString("base64")`. La vérification du modèle réutilise `checkMistralModel`.
- [ ] **Step 4 :** mêmes tests, plus `boundaries`. Attendu : PASS.
- [ ] **Step 5 :** commit `import mémoire : lecteur de documents Mistral (UE)`.

### Task 4 : Route de proposition (`apps/api`)

**Files:**
- Modify: `apps/api/src/ai/metered.ts` (`meteredDocumentReader`), `apps/api/src/ai/tasks.ts` (`MEMORY_IMPORT = { name: "memoire_import", essential: false }`)
- Create: `apps/api/src/routes/memory-import.ts`, `memory-import.integration.test.ts`
- Modify: `apps/api/src/server.ts` (enregistrement), `apps/api/src/routes/onboarding.ts` + `packages/shared/src/onboarding/schemas.ts` (`memoryImport: boolean` dans l'état)

**Interfaces:**
- Consumes: Tasks 1 to 3.
- Produces:
  - `POST /company/memory/proposal` (corps `application/pdf`, `ADMIN_ONLY`, `bodyLimit: 5 * 1024 * 1024`) → 200 `memoryProposalResponseSchema` | 403 | 413 | 415 ;
  - `meteredDocumentReader(deps & {reader}, run).read(req)` → `DocumentReadResult | {ok:false, reason:"BUDGET"}` ;
  - `onboardingState.memoryImport: boolean`.

- [ ] **Step 1 : Tests d'intégration en échec** (faux lecteur) :
  - salarié → 403 ;
  - corps `hello` avec `application/pdf` → 415, aucun appel au lecteur ;
  - 5 Mo + 1 octet → 413 ;
  - extraction valide → `{ok:true, extraction}` avec centimes convertis ;
  - `kind:"AUTRE"` → `PAS_UNE_FACTURE` ;
  - `REPONSE_INVALIDE` → `ILLISIBLE`, consommation enregistrée ;
  - lecteur `off` → `INDISPONIBLE`, et `memoryImport:false` dans l'état du parcours ;
  - budget à 100 % → `BUDGET`, aucun appel ;
  - ligne `ai_usage` avec `task = "memoire_import"`, `pages = 3`, `model = "mistral-ocr-4-1"` ;
  - **`company_memory` identique avant et après** ;
  - libellé piégé contenant un email → ligne absente de la réponse ;
  - journal espionné : ni libellé ni octet du PDF.
- [ ] **Step 2 :** `pnpm --filter @timbak/api test:integration memory-import`. Attendu : FAIL.
- [ ] **Step 3 :** implémenter. Analyseur `application/pdf` en `parseAs: "buffer"` limité à la route. Contrôler les 5 premiers octets `%PDF-`. Appel : `pages: [0,1,2]`, prompt issu de la spec §5.2, puis `toInvoiceExtraction`. Journal : `("import mémoire", { raison, pages })`.
- [ ] **Step 4 :** même commande, puis `pnpm test:integration` complet. Attendu : PASS.
- [ ] **Step 5 :** commit `import mémoire : route de proposition (dirigeant, sans écriture)`.

### Task 5 : Écran (`packages/ui`) et vérification réelle

**Files:**
- Modify: `packages/ui/src/api/client.ts` (`proposeMemory(pdf: Blob): Promise<MemoryProposalResponse>`), `packages/ui/src/screens/onboarding/EtapeMemoire.tsx`
- Create: `packages/ui/src/screens/onboarding/ImportFactures.tsx`
- Test: `apps/desktop/e2e/memoire-import.spec.ts`, `apps/mobile/e2e/memoire-import.spec.ts`, fixtures `e2e/fixtures/facture-1.pdf`, `facture-2.pdf` (PDF minimaux générés à la main, sans donnée réelle)

**Interfaces:**
- Consumes: `proposeMemory`, `buildMemoryProposal`, `onboardingState.memoryImport`.

- [ ] **Step 1 : e2e en échec** (API en `MISTRAL_MODE=fake`, faux lecteur scripté par le support e2e), Desktop et Mobile :
  - bouton « Remplir à partir de 2 anciennes factures » visible ;
  - 2 PDF choisis → 2 prestations pré-remplies et bandeau « Proposé d'après vos factures » ;
  - un prix corrigé, puis Enregistrer → `GET /onboarding/state` montre la version corrigée ;
  - un autre parcours (import puis « Plus tard ») → `memory` reste `null` ;
  - 1 PDF « AUTRE » + 1 valide → message et proposition partielle ;
  - bouton absent si `memoryImport:false` ;
  - aucun mot interdit, zéro erreur console, cibles ≥ 48 px (Mobile).
- [ ] **Step 2 :** `PLAYWRIGHT_CHROMIUM_PATH=/opt/pw-browsers/chromium pnpm test:e2e`. Attendu : FAIL sur les nouveaux tests.
- [ ] **Step 3 :** implémenter. `<input type="file" accept="application/pdf" multiple>` : au plus 2 fichiers, refus côté écran au-delà de 5 Mo. Les fichiers sont envoyés l'un après l'autre. La proposition remplit l'état `offers` et `clientAddress` du formulaire. Le bandeau est ambre et le bouton principal reste « Enregistrer ».
- [ ] **Step 4 :** même commande. Attendu : PASS. Captures Desktop et Mobile dans `/mnt/project-files/captures/import-memoire/`.
- [ ] **Step 5 :** commit `import mémoire : écran d'import et vérification`.

### Task 6 : Consigner

- [ ] ADR-024 dans `.claude/memory/DECISIONS.md` (lecture de document Mistral UE, proposition sans écriture, PDF non conservé, colonne `pages`).
- [ ] `PROGRESS.md` (journal + case T1.1 import). `docs/ops-fournisseurs-ia.md` : `MISTRAL_OCR_MODEL` et vérification de l'OCR sur l'adresse UE.
- [ ] Commit `import mémoire : ADR-024, PROGRESS`.

## Vérification finale

- `pnpm typecheck`, `pnpm test`, `pnpm test:integration`, `pnpm test:e2e` (Desktop + Mobile), `scripts/check-strict.sh` : tous verts.
- Revue indépendante (agent Fable, obligatoire : permissions de l'IA et contenu externe), corrections RED→GREEN, puis PR vers `main`. Fusion seulement avec l'accord de Nicolas.
