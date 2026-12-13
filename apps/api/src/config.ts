import { createBrevoSender } from "./providers/brevo.js";
import { createConsoleSender, type EmailSender } from "./providers/email.js";

/** Configuration de l'API, lue depuis les variables d'environnement (jamais depuis un fichier commité). */
export interface Config {
  appDatabaseUrl: string;
  /** Redis de la file des actions validées (BullMQ, ADR-022). Obligatoire pour l'API et le worker. */
  redisUrl: string;
  authSecret: string;
  brevoApiKey: string | null;
  emailFrom: string;
  appOrigins: string[];
  isProduction: boolean;
  /** Mode développement explicite (`EMAIL_MODE=console`) : codes affichés dans le terminal au lieu d'être envoyés. */
  consoleEmail: boolean;
  /** Derrière le proxy de Coolify : lire la vraie adresse du client (limiteur d'essais). */
  trustProxy: number | false;
  /** Annuaire officiel des entreprises : `fake` (développement), `live` (clé INSEE), `off` (saisie manuelle seulement). */
  sirene: { mode: "live"; apiKey: string } | { mode: "fake" } | { mode: "off" };
}

/** Valeur factice de `.env.example` : interdite en production. */
export const DEV_AUTH_SECRET = "dev-uniquement-changer-en-production-32c";

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const isProduction = env["NODE_ENV"] === "production";
  const authSecret = env["AUTH_SECRET"] ?? "";
  if (authSecret.length < 32) throw new Error("AUTH_SECRET doit faire au moins 32 caractères.");
  const brevoApiKey = env["BREVO_API_KEY"]?.trim() || null;
  // Le mode développement doit être demandé explicitement : oublier NODE_ENV ne suffit pas à l'activer.
  const consoleEmail = env["EMAIL_MODE"] === "console";
  if (consoleEmail && isProduction) throw new Error("EMAIL_MODE=console est interdit en production.");
  if (!consoleEmail && brevoApiKey === null) throw new Error("BREVO_API_KEY est obligatoire (ou EMAIL_MODE=console en développement).");
  if (!consoleEmail && authSecret === DEV_AUTH_SECRET) throw new Error("AUTH_SECRET de développement réservé à EMAIL_MODE=console.");
  const appDatabaseUrl = env["APP_DATABASE_URL"];
  if (!appDatabaseUrl) throw new Error("APP_DATABASE_URL est obligatoire.");
  const redisUrl = env["REDIS_URL"]?.trim();
  if (!redisUrl) throw new Error("REDIS_URL est obligatoire.");
  const sireneMode = env["SIRENE_MODE"];
  if (sireneMode === "fake" && isProduction) throw new Error("SIRENE_MODE=fake est interdit en production.");
  const sireneKey = env["SIRENE_API_KEY"]?.trim() || null;
  const sirene: Config["sirene"] = sireneMode === "fake" ? { mode: "fake" } : sireneKey ? { mode: "live", apiKey: sireneKey } : { mode: "off" };
  return {
    sirene,
    appDatabaseUrl,
    redisUrl,
    authSecret,
    brevoApiKey,
    emailFrom: env["EMAIL_FROM"] ?? "no-reply@timbak.local",
    appOrigins: (env["APP_ORIGINS"] ?? "")
      .split(",")
      .map((o) => o.trim())
      .filter((o) => o.length > 0),
    isProduction,
    consoleEmail,
    // Nombre de proxys de confiance devant l'API (1 derrière Coolify) : ne jamais faire confiance à toute la chaîne.
    trustProxy: /^\d+$/.test(env["TRUST_PROXY"] ?? "") ? Number(env["TRUST_PROXY"]) : false,
  };
}

/** Mode console seulement si EMAIL_MODE=console (développement ; refusé en production par loadConfig). */
export function emailSenderFor(config: Config): EmailSender {
  return config.consoleEmail || !config.brevoApiKey
    ? createConsoleSender((line) => console.log(line), process.env["DEV_EMAIL_OUTBOX"])
    : createBrevoSender({ apiKey: config.brevoApiKey, from: config.emailFrom });
}
