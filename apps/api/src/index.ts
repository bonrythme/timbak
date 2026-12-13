import { createDb } from "@timbak/db";
import { loadConfig } from "./config.js";
import { createBrevoSender } from "./providers/brevo.js";
import { createConsoleSender } from "./providers/email.js";
import { buildServer } from "./server.js";

const config = loadConfig(process.env);
const { db } = createDb(config.appDatabaseUrl);
// Sans clé Brevo (développement seulement : loadConfig refuse ce cas en production), le code s'affiche ici.
const email = config.brevoApiKey
  ? createBrevoSender({ apiKey: config.brevoApiKey, from: config.emailFrom })
  : createConsoleSender((line) => console.log(line), process.env["DEV_EMAIL_OUTBOX"]);

const server = buildServer({ db, config, email, logger: { level: config.isProduction ? "info" : "warn" } });
const port = Number(process.env["PORT"] ?? 3000);

server.listen({ port, host: "0.0.0.0" }).catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
