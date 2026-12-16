import { createDb } from "@timbak/db";
import { checkRedisAtStartup } from "./ops/redis-guard.js";
import { createBullScheduler } from "./actions/bull-scheduler.js";
import { startReminderWorker } from "./actions/reminder-job.js";
import { startActionWorker } from "./actions/worker-runtime.js";
import { assertAiReady, checkDocumentsReady, documentReaderFor, einvoicePlatformFor, emailSenderFor, fieldTranscriberFor, llmFor, loadConfig } from "./config.js";
import { startEinvoiceWorker } from "./einvoice/bull-einvoice.js";
import { startFieldWorker } from "./field-ai/bull-field.js";
import { startFolderWorker } from "./folders/bull-folders.js";
import { startRequestWorker } from "./requests/bull-requests.js";
import { startConservationWorker } from "./conservation/bull-conservation.js";
import { startCalendarWorker } from "./calendar/bull-calendar.js";
import { fakeFetcher, liveFetcher } from "./calendar/refresh.js";
import { parseInWorker } from "./calendar/parse-isolated.js";
import { createDictationFakeLlm } from "./providers/llm-fake-dictation.js";

/** Worker des actions validées (T1.2, ADR-022), lancé à part de l'API : un redémarrage de l'API ne coupe pas un envoi. */
const config = loadConfig(process.env);
// Redis persistant et sans éviction en production, sinon refus de démarrer (T4.3, ADR-047).
await checkRedisAtStartup(config.redisUrl, config.isProduction);
// Assistant (T1.3, ADR-023) : modèle vérifié sur l'adresse européenne avant tout démarrage.
await assertAiReady(config);
const { db, close: closeDb } = createDb(config.appDatabaseUrl);
const scheduler = createBullScheduler(config.redisUrl);
const worker = startActionWorker({
  db,
  email: emailSenderFor(config),
  redisUrl: config.redisUrl,
  scheduler,
  sweepEveryMs: 60_000,
  depot: config.depot,
  log: (event, fields) => console.log(JSON.stringify({ worker: event, ...fields })),
});
// Factures électroniques (T2.4 étape 3a, ADR-032) : lecture toutes les 15 minutes et envois de statuts.
const einvoicePlatform = einvoicePlatformFor(config);
const einvoiceWorker = einvoicePlatform
  ? await startEinvoiceWorker({
      db,
      platform: einvoicePlatform,
      tokenKey: config.einvoice.tokenKey,
      redisUrl: config.redisUrl,
      log: (event, fields) => console.log(JSON.stringify({ factures_electroniques: event, ...fields })),
    })
  : null;
// Relances d'impayés (T2.5, ADR-035) : passage chaque heure, préparation à partir de 08:00 heure du territoire.
const reminderWorker = await startReminderWorker({
  db,
  redisUrl: config.redisUrl,
  log: (event, fields) => console.log(JSON.stringify({ relances: event, ...fields })),
});
// Vocaux du terrain (T3.2 étape 2, ADR-040) : mis par écrit (Gladia) et rangés (Mistral), rattrapage 5 min, purge 03:00.
const fieldWorker = await startFieldWorker({
  db,
  redisUrl: config.redisUrl,
  transcriber: fieldTranscriberFor(config),
  llm: config.ai.llm.mode === "fake" ? createDictationFakeLlm() : llmFor(config),
  log: (event, fields) => console.log(JSON.stringify({ terrain: event, ...fields })),
});
// Pièces reçues des clients (T3.3 étape 2, ADR-042) : avis automatique facultatif (ADR-011), rattrapage 5 min.
const folderLlm = config.ai.llm.mode === "fake" ? createDictationFakeLlm() : llmFor(config);
const folderReader = (await checkDocumentsReady(config)) ? documentReaderFor(config) : null;
const folderWorker = await startFolderWorker({
  db,
  redisUrl: config.redisUrl,
  llm: folderLlm,
  reader: folderReader,
  log: (event, fields) => console.log(JSON.stringify({ dossiers: event, ...fields })),
});
// Demandes entrantes (T4.1 étape 2, ADR-045) : lecture par l'assistant (facultative), rattrapage 5 min.
const requestWorker = await startRequestWorker({
  db,
  redisUrl: config.redisUrl,
  llm: config.ai.llm.mode === "fake" ? createDictationFakeLlm() : llmFor(config),
  log: (event, fields) => console.log(JSON.stringify({ demandes: event, ...fields })),
});
// Agendas (T4.1, ADR-044) : lecture des heures occupées toutes les 15 minutes ; adresse jamais journalisée.
const calendarWorker = await startCalendarWorker({
  db,
  redisUrl: config.redisUrl,
  urlKey: config.agenda.urlKey,
  fetcher: config.agenda.fake ? fakeFetcher(() => new Date()) : liveFetcher(),
  // Fichier lu dans un fil à part, arrêté au-delà de 5 s : un agenda piégé ne bloque jamais les autres files.
  parse: parseInWorker,
  log: (event, fields) => console.log(JSON.stringify({ agendas: event, ...fields })),
});
// Conservation (T4.3 1b, ADR-048) : avis 30 jours avant, effacements permis, comptes jamais confirmés ; 03:45 Paris.
const conservationWorker = await startConservationWorker({
  db,
  redisUrl: config.redisUrl,
  email: emailSenderFor(config),
  log: (event, fields) => console.log(JSON.stringify({ conservation: event, ...fields })),
});
console.log(JSON.stringify({ worker: "pret" }));

let stopping = false;
async function stop(): Promise<void> {
  if (stopping) return;
  stopping = true;
  await worker.close();
  await einvoiceWorker?.close();
  await reminderWorker.close();
  await fieldWorker.close();
  await folderWorker.close();
  await requestWorker.close();
  await calendarWorker.close();
  await conservationWorker.close();
  await scheduler.close();
  await closeDb();
  console.log(JSON.stringify({ worker: "arret_propre" }));
  process.exit(0);
}
process.on("SIGINT", () => void stop());
process.on("SIGTERM", () => void stop());
// Une erreur imprévue est journalisée sans contenu et ne fait pas tomber le worker.
process.on("unhandledRejection", () => console.error(JSON.stringify({ worker: "rejet_non_gere" })));
