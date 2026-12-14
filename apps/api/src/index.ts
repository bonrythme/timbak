import { createDb } from "@timbak/db";
import { createBullScheduler } from "./actions/bull-scheduler.js";
import { assertAiReady, checkDocumentsReady, documentReaderFor, emailSenderFor, llmFor, loadConfig, transcriberFor } from "./config.js";
import { createDictationFakeLlm } from "./providers/llm-fake-dictation.js";
import { offDirectory, createSireneDirectory } from "./providers/sirene.js";
import { createFakeDirectory } from "./providers/sirene-fake.js";
import { buildServer } from "./server.js";

const config = loadConfig(process.env);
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

const server = buildServer({ db, config, email, directory, scheduler, documentReader, llm, transcriber, logger: { level: config.isProduction ? "info" : "warn" } });
const port = Number(process.env["PORT"] ?? 3000);

server.listen({ port, host: "0.0.0.0" }).catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
