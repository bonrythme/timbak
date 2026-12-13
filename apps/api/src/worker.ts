import { createDb } from "@timbak/db";
import { createBullScheduler } from "./actions/bull-scheduler.js";
import { startActionWorker } from "./actions/worker-runtime.js";
import { assertAiReady, emailSenderFor, loadConfig } from "./config.js";

/** Worker des actions validées (T1.2, ADR-022), lancé à part de l'API : un redémarrage de l'API ne coupe pas un envoi. */
const config = loadConfig(process.env);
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
  log: (event, fields) => console.log(JSON.stringify({ worker: event, ...fields })),
});
console.log(JSON.stringify({ worker: "pret" }));

let stopping = false;
async function stop(): Promise<void> {
  if (stopping) return;
  stopping = true;
  await worker.close();
  await scheduler.close();
  await closeDb();
  process.exit(0);
}
process.on("SIGINT", () => void stop());
process.on("SIGTERM", () => void stop());
// Une erreur imprévue est journalisée sans contenu et ne fait pas tomber le worker.
process.on("unhandledRejection", () => console.error(JSON.stringify({ worker: "rejet_non_gere" })));
