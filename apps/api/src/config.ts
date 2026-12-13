import { hasPrice } from "@timbak/shared";
import { createBrevoSender } from "./providers/brevo.js";
import { createConsoleSender, type EmailSender } from "./providers/email.js";
import { createFakeLlm, type Llm } from "./providers/llm.js";
import { createGladiaTranscriber } from "./providers/gladia.js";
import { createFakeDocumentReader, type DocumentReader } from "./providers/document-reader.js";
import { checkMistralModel, createMistralDocumentReader, createMistralLlm } from "./providers/mistral.js";
import { createFakeTranscriber, type Transcriber } from "./providers/transcriber.js";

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
  /** Assistant (T1.3, ADR-023) : sans clé ni mode simulé, l'assistant est simplement indisponible. */
  ai: {
    llm: { mode: "live"; apiKey: string; model: string } | { mode: "fake" } | { mode: "off" };
    transcriber: { mode: "live"; apiKey: string } | { mode: "fake" } | { mode: "off" };
    /** Lecture de document (ADR-024) : `MISTRAL_OCR_MODEL` avec la clé Mistral ; sinon l'import de factures est caché. */
    documents: { mode: "live"; apiKey: string; model: string } | { mode: "fake" } | { mode: "off" };
  };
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
  const mistralMode = env["MISTRAL_MODE"];
  if (mistralMode === "fake" && isProduction) throw new Error("MISTRAL_MODE=fake est interdit en production.");
  const mistralKey = env["MISTRAL_API_KEY"]?.trim() || null;
  const mistralModel = env["MISTRAL_MODEL"]?.trim() || null;
  if (mistralMode !== "fake" && mistralKey && !mistralModel) throw new Error("MISTRAL_MODEL est obligatoire avec MISTRAL_API_KEY.");
  if (mistralMode !== "fake" && mistralKey && mistralModel && !hasPrice(mistralModel)) {
    throw new Error("MISTRAL_MODEL n'a pas de tarif dans packages/shared/src/ai/prices.ts : l'ajouter avant de l'utiliser.");
  }
  const llm: Config["ai"]["llm"] =
    mistralMode === "fake" ? { mode: "fake" } : mistralKey && mistralModel ? { mode: "live", apiKey: mistralKey, model: mistralModel } : { mode: "off" };
  const ocrModel = env["MISTRAL_OCR_MODEL"]?.trim() || null;
  if (mistralMode !== "fake" && mistralKey && ocrModel && !hasPrice(ocrModel)) {
    throw new Error("MISTRAL_OCR_MODEL n'a pas de tarif dans packages/shared/src/ai/prices.ts : l'ajouter avant de l'utiliser.");
  }
  const documents: Config["ai"]["documents"] =
    mistralMode === "fake" ? { mode: "fake" } : mistralKey && ocrModel ? { mode: "live", apiKey: mistralKey, model: ocrModel } : { mode: "off" };
  const gladiaMode = env["GLADIA_MODE"];
  if (gladiaMode === "fake" && isProduction) throw new Error("GLADIA_MODE=fake est interdit en production.");
  const gladiaKey = env["GLADIA_API_KEY"]?.trim() || null;
  const transcriber: Config["ai"]["transcriber"] = gladiaMode === "fake" ? { mode: "fake" } : gladiaKey ? { mode: "live", apiKey: gladiaKey } : { mode: "off" };
  return {
    sirene,
    ai: { llm, transcriber, documents },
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

/** Modèle de langage selon la configuration ; `null` = assistant indisponible. `fakeScript` : réponses du mode simulé. */
export function llmFor(config: Config, fakeScript: unknown[] = []): Llm | null {
  const c = config.ai.llm;
  return c.mode === "fake" ? createFakeLlm(fakeScript) : c.mode === "live" ? createMistralLlm({ apiKey: c.apiKey, model: c.model }) : null;
}

/**
 * Au démarrage (API et worker) : refuse de démarrer si Mistral répond nettement que le modèle n'est pas servi par
 * l'adresse européenne (ou que la clé est refusée). Si Mistral est injoignable, on démarre quand même : l'assistant ne
 * doit jamais empêcher factures, planning ou envois validés ; chaque appel échouera proprement (INDISPONIBLE).
 */
export async function assertAiReady(config: Config, fetchFn?: typeof fetch, warn: (msg: string) => void = (m) => console.warn(m)): Promise<void> {
  const c = config.ai.llm;
  if (c.mode !== "live") return;
  const status = await checkMistralModel({ apiKey: c.apiKey, model: c.model, ...(fetchFn ? { fetchFn } : {}) });
  if (status === "ABSENT") throw new Error("Le modèle MISTRAL_MODEL n'est pas disponible sur l'adresse européenne de Mistral (ou la clé est refusée).");
  if (status === "INJOIGNABLE") warn(JSON.stringify({ assistant: "mistral injoignable au démarrage, modèle non vérifié" }));
}

/** Transcription de la voix selon la configuration ; `null` = indisponible. */
export function transcriberFor(config: Config): Transcriber | null {
  const c = config.ai.transcriber;
  return c.mode === "fake"
    ? createFakeTranscriber()
    : c.mode === "live"
      ? createGladiaTranscriber({ apiKey: c.apiKey, onIssue: (what) => console.warn(JSON.stringify({ assistant: "anomalie", what })) })
      : null;
}

/** Lecteur de documents selon la configuration ; `null` = import de factures indisponible. */
export function documentReaderFor(config: Config): DocumentReader | null {
  const c = config.ai.documents;
  return c.mode === "fake" ? createFakeDocumentReader("from-pdf") : c.mode === "live" ? createMistralDocumentReader({ apiKey: c.apiKey, model: c.model }) : null;
}

/**
 * Au démarrage : le modèle de lecture est-il servi par l'adresse européenne ? Jamais de refus de démarrer
 * (fonction facultative). Absent → `false` (bouton d'import caché) ; injoignable → `true` (chaque appel échouera proprement).
 */
export async function checkDocumentsReady(config: Config, fetchFn?: typeof fetch, warn: (msg: string) => void = (m) => console.warn(m)): Promise<boolean> {
  const c = config.ai.documents;
  if (c.mode === "fake") return true;
  if (c.mode === "off") return false;
  const status = await checkMistralModel({ apiKey: c.apiKey, model: c.model, ...(fetchFn ? { fetchFn } : {}) });
  if (status === "ABSENT") warn(JSON.stringify({ assistant: "MISTRAL_OCR_MODEL absent de l'adresse européenne : import de factures désactivé" }));
  if (status === "INJOIGNABLE") warn(JSON.stringify({ assistant: "mistral injoignable au démarrage, modèle de lecture non vérifié" }));
  return status !== "ABSENT";
}
