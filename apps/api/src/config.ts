/** Configuration de l'API, lue depuis les variables d'environnement (jamais depuis un fichier commité). */
export interface Config {
  appDatabaseUrl: string;
  authSecret: string;
  brevoApiKey: string | null;
  emailFrom: string;
  appOrigins: string[];
  isProduction: boolean;
  /** Derrière le proxy de Coolify : lire la vraie adresse du client (limiteur d'essais). */
  trustProxy: boolean;
}

/** Valeur factice de `.env.example` : interdite en production. */
export const DEV_AUTH_SECRET = "dev-uniquement-changer-en-production-32c";

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const isProduction = env["NODE_ENV"] === "production";
  const authSecret = env["AUTH_SECRET"] ?? "";
  if (authSecret.length < 32) throw new Error("AUTH_SECRET doit faire au moins 32 caractères.");
  const brevoApiKey = env["BREVO_API_KEY"]?.trim() || null;
  if (isProduction && brevoApiKey === null) throw new Error("BREVO_API_KEY est obligatoire en production.");
  if (isProduction && authSecret === DEV_AUTH_SECRET) throw new Error("AUTH_SECRET de développement interdit en production.");
  const appDatabaseUrl = env["APP_DATABASE_URL"];
  if (!appDatabaseUrl) throw new Error("APP_DATABASE_URL est obligatoire.");
  return {
    appDatabaseUrl,
    authSecret,
    brevoApiKey,
    emailFrom: env["EMAIL_FROM"] ?? "no-reply@timbak.local",
    appOrigins: (env["APP_ORIGINS"] ?? "")
      .split(",")
      .map((o) => o.trim())
      .filter((o) => o.length > 0),
    isProduction,
    trustProxy: env["TRUST_PROXY"] === "true",
  };
}
