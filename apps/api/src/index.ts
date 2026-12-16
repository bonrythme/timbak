import { createDb } from "@timbak/db";
import { checkRedisAtStartup } from "./ops/redis-guard.js";
import { createBullScheduler } from "./actions/bull-scheduler.js";
import { assertAiReady, checkDocumentsReady, documentReaderFor, einvoicePlatformFor, emailSenderFor, llmFor, loadConfig, transcriberFor } from "./config.js";
import { createBullEinvoiceQueue } from "./einvoice/bull-einvoice.js";
import { createDictationFakeLlm } from "./providers/llm-fake-dictation.js";
import { offDirectory, createSireneDirectory } from "./providers/sirene.js";
import { createFakeDirectory } from "./providers/sirene-fake.js";
import { createBullFieldEnqueue } from "./field-ai/bull-field.js";
import { createBullFolderEnqueue } from "./folders/bull-folders.js";
import { createBullRequestEnqueue } from "./requests/bull-requests.js";
import { createBullCalendarEnqueue } from "./calendar/bull-calendar.js";
import { buildServer } from "./server.js";

const config = loadConfig(process.env);
// Redis persistant et sans éviction en production, sinon refus de démarrer (T4.3, ADR-047).
await checkRedisAtStartup(config.redisUrl, config.isProduction);
// Assistant (T1.3, ADR-023) : modèle vérifié sur l'adresse européenne avant tout démarrage.
await assertAiReady(config);
// Import de factures (ADR-024) : caché si le modèle de lecture n'est pas servi en Europe (jamais bloquant).
const documentReader = (await checkDocumentsReady(config)) ? documentReaderFor(config) : null;
const { db } = createDb(config.appDatabaseUrl);
const email = emailSenderFor(config);
const scheduler = createBullScheduler(config.redisUrl);
// Dictée d'un devis (T2.2 étape 2) : en mode simulé, un faux assistant qui repère les noms du catalogue.
const llm = config.ai.llm.mode === "fake" ? createDictationFakeLlm() : llmFor(config);
const transcriber = transcriberFor(config);

// Annuaire : simulé (développement), réel (clé INSEE) ou coupé (saisie manuelle seulement).
const directory =
  config.sirene.mode === "fake" ? createFakeDirectory() : config.sirene.mode === "live" ? createSireneDirectory({ apiKey: config.sirene.apiKey, onIssue: (what) => console.warn(`annuaire : ${what}`) }) : offDirectory;

// Factures électroniques (T2.4 étape 3a, ADR-032) : cachées si SUPERPDP_MODE=off.
const einvoicePlatform = einvoicePlatformFor(config);
const einvoice = {
  platform: einvoicePlatform,
  tokenKey: config.einvoice.tokenKey,
  dailyActivations: config.einvoice.dailyActivations,
  queue: einvoicePlatform ? createBullEinvoiceQueue(config.redisUrl) : null,
};

// File « terrain » (T3.2 étape 2) : le worker met les vocaux par écrit et les range.
const fieldEnqueue = createBullFieldEnqueue(config.redisUrl);
// File « dossiers » (T3.3 étape 2) : avis automatique sur chaque pièce reçue.
const folderQueue = createBullFolderEnqueue(config.redisUrl);
// File « agendas » (T4.1) : [Actualiser] et l'ajout d'un agenda y ajoutent une lecture.
const calendarQueue = createBullCalendarEnqueue(config.redisUrl);
// File « demandes » (T4.1 étape 2) : lecture des demandes par l'assistant (seulement s'il est configuré).
const requestQueue = llm ? createBullRequestEnqueue(config.redisUrl) : null;
const server = buildServer({ db, config, email, directory, scheduler, documentReader, llm, transcriber, einvoice, fieldEnqueue, folderEnqueue: folderQueue.enqueue, depot: config.depot, requestLink: config.requestLink, inbound: config.inbound, requestEnqueue: requestQueue?.enqueue ?? null, agenda: config.agenda, calendarEnqueue: calendarQueue.enqueue, logger: { level: config.isProduction ? "info" : "warn" } });
const port = Number(process.env["PORT"] ?? 3000);

server.listen({ port, host: "0.0.0.0" }).catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
