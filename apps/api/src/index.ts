import { createDb } from "@timbak/db";
import { loadConfig } from "./config.js";
import { createBrevoSender } from "./providers/brevo.js";
import { createConsoleSender } from "./providers/email.js";
import { offDirectory, createSireneDirectory } from "./providers/sirene.js";
import { createFakeDirectory } from "./providers/sirene-fake.js";
import { buildServer } from "./server.js";

const config = loadConfig(process.env);
const { db } = createDb(config.appDatabaseUrl);
// Mode console seulement si EMAIL_MODE=console (développement ; refusé en production par loadConfig).
const email =
  config.consoleEmail || !config.brevoApiKey
    ? createConsoleSender((line) => console.log(line), process.env["DEV_EMAIL_OUTBOX"])
    : createBrevoSender({ apiKey: config.brevoApiKey, from: config.emailFrom });

// Annuaire : simulé (développement), réel (clé INSEE) ou coupé (saisie manuelle seulement).
const directory =
  config.sirene.mode === "fake" ? createFakeDirectory() : config.sirene.mode === "live" ? createSireneDirectory({ apiKey: config.sirene.apiKey, onIssue: (what) => console.warn(`annuaire : ${what}`) }) : offDirectory;

const server = buildServer({ db, config, email, directory, logger: { level: config.isProduction ? "info" : "warn" } });
const port = Number(process.env["PORT"] ?? 3000);

server.listen({ port, host: "0.0.0.0" }).catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
