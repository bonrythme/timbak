import type { DepotLinkConfig } from "./folders/depot-link.js";
import type { RequestLinkConfig } from "./requests/link-token.js";
import { addDays, emailSchema, hasPrice, localDate, normalizeEmail } from "@timbak/shared";
import { createBrevoSender } from "./providers/brevo.js";
import { createConsoleSender, type EmailSender } from "./providers/email.js";
import { createFakeEInvoicePlatform, type EInvoicePlatform } from "./providers/einvoice.js";
import { createSuperPdpPlatform } from "./providers/superpdp.js";
import { createFakeLlm, type Llm } from "./providers/llm.js";
import { createGladiaTranscriber } from "./providers/gladia.js";
import { createFakeDocumentReader, type DocumentReader } from "./providers/document-reader.js";
import { checkMistralModel, createMistralDocumentReader, createMistralLlm } from "./providers/mistral.js";
import { createFakeFieldTranscriber, createFakeTranscriber, type Transcriber } from "./providers/transcriber.js";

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
  /**
   * Compte de démonstration pour la relecture d'Apple (T4.3 1c, ADR-049, accord de Nicolas du 16/12) : seule cette adresse
   * reçoit ce code fixe au lieu d'un code tiré au hasard ; tout le reste du parcours (expiration, 5 essais, plafonds)
   * est inchangé. Désactivé sans les deux variables ; à retirer dès la relecture passée.
   */
  reviewDemo: ReviewDemo | null;
  /** Derrière le proxy de Coolify : lire la vraie adresse du client (limiteur d'essais). */
  trustProxy: number | false;
  /** Retours des pilotes (18/12) : adresse qui reçoit « Faire un retour » ; null = bouton présent, envoi indisponible (503). */
  feedbackTo: string | null;
  /** Accès suspendus (19/12) : emails normalisés, connexion et toute requête authentifiée refusées (403). */
  blockedEmails: string[];
  /** Alerte d'inscription (19/12) : adresse prévenue à chaque nouveau compte dirigeant ; null = pas d'alerte. */
  adminNotifyEmail: string | null;
  /** Annuaire officiel des entreprises : `fake` (développement), `live` (clé INSEE), `off` (saisie manuelle seulement). */
  sirene: { mode: "live"; apiKey: string } | { mode: "fake" } | { mode: "off" };
  /** Assistant (T1.3, ADR-023) : sans clé ni mode simulé, l'assistant est simplement indisponible. */
  ai: {
    llm: { mode: "live"; apiKey: string; model: string } | { mode: "fake" } | { mode: "off" };
    transcriber: { mode: "live"; apiKey: string } | { mode: "fake" } | { mode: "off" };
    /** Lecture de document (ADR-024) : `MISTRAL_OCR_MODEL` avec la clé Mistral ; sinon l'import de factures est caché. */
    documents: { mode: "live"; apiKey: string; model: string } | { mode: "fake" } | { mode: "off" };
  };
  /**
   * Factures électroniques (T2.4 étape 3a, ADR-032). `off` : fonction cachée. `fake` : plateforme simulée (développement,
   * tests de bout en bout), interdite en production. Les secrets ne sont jamais journalisés.
   */
  einvoice:
    | { mode: "off" | "fake"; tokenKey: Buffer; dailyActivations: number }
    | { mode: "sandbox" | "production"; clientId: string; clientSecret: string; redirectUri: string; tokenKey: Buffer; dailyActivations: number };
  /** Lien de dépôt des dossiers administratifs (T3.3, ADR-042) : absent = dossiers utilisables, lien indisponible. */
  depot: DepotLinkConfig | null;
  /** Lien de demande public (T4.1 étape 2, ADR-045) ; null = indisponible. */
  requestLink: RequestLinkConfig | null;
  /** Planning (T4.1, ADR-044) : agendas lus et flux publié. */
  agenda: AgendaConfig;
  /** Adresse de transfert des emails (T4.1 PR 2b, ADR-045) ; null = indisponible. */
  inbound: InboundConfig | null;
}

/**
 * Adresse de transfert (T4.1 PR 2b, ADR-045) : `INBOUND_DOMAIN` (sous-domaine de réception Brevo), `INBOUND_ADDRESS_KEY`
 * (32 octets en base64, chiffre la copie de l'adresse) et `BREVO_INBOUND_TOKEN` (≥ 32 octets, attendu à chaque appel
 * de Brevo). Jamais journalisés.
 */
export interface InboundConfig {
  domain: string;
  addressKey: Buffer;
  webhookToken: Buffer;
}

/**
 * Agendas (T4.1, ADR-044) : deux clés **séparées** (ajustement 1 de Nicolas). `urlKey` chiffre les adresses privées
 * des agendas (AES-256-GCM) ; `feedSecret` signe les jetons du flux publié (HMAC). Jamais journalisées.
 */
export interface AgendaConfig {
  urlKey: Buffer;
  feedSecret: Buffer;
  /** Adresse publique de l'API pour le lien du flux ; absente = lien du flux indisponible. */
  publicUrl: string | null;
  /** `CALENDAR_MODE=fake` (développement, tests de bout en bout) : agenda simulé, aucune sortie réseau. */
  fake: boolean;
}

/** Clés de développement seulement (aucune donnée réelle n'est chiffrée avec) ; refusées en production. */
const DEV_CALENDAR_URL_KEY = Buffer.alloc(32, 0x3c);
const DEV_AGENDA_FEED_SECRET = Buffer.from("dev-uniquement-flux-agenda-timbak-32o", "utf8");

/**
 * `CALENDAR_URL_KEY` (32 octets en base64) et `AGENDA_FEED_SECRET` (32 octets au moins) : obligatoires et distincts
 * en production ; clés de développement sinon. `AGENDA_PUBLIC_URL` (sinon `DEPOT_PUBLIC_URL`) : https en production.
 */
export function loadAgenda(env: NodeJS.ProcessEnv, isProduction: boolean): AgendaConfig {
  const mode = env["CALENDAR_MODE"]?.trim() || "";
  if (mode !== "" && mode !== "fake") throw new Error("CALENDAR_MODE : seul « fake » est permis (développement).");
  if (mode === "fake" && isProduction) throw new Error("CALENDAR_MODE=fake est interdit en production.");
  const keyB64 = env["CALENDAR_URL_KEY"]?.trim() || "";
  const secret = env["AGENDA_FEED_SECRET"] ?? "";
  if (isProduction && (!keyB64 || !secret)) throw new Error("CALENDAR_URL_KEY et AGENDA_FEED_SECRET sont obligatoires en production.");
  const urlKey = keyB64 ? Buffer.from(keyB64, "base64") : DEV_CALENDAR_URL_KEY;
  if (urlKey.length !== 32) throw new Error("CALENDAR_URL_KEY doit faire 32 octets (en base64).");
  const feedSecret = secret ? Buffer.from(secret, "utf8") : DEV_AGENDA_FEED_SECRET;
  if (feedSecret.length < 32) throw new Error("AGENDA_FEED_SECRET doit faire au moins 32 octets.");
  // Même texte recopié dans les deux variables, ou mêmes octets : refusé.
  if ((keyB64 !== "" && secret.trim() === keyB64) || (urlKey.equals(feedSecret.subarray(0, 32)) && feedSecret.length === 32)) throw new Error("CALENDAR_URL_KEY et AGENDA_FEED_SECRET doivent être différents.");
  const url = (env["AGENDA_PUBLIC_URL"]?.trim() || env["DEPOT_PUBLIC_URL"]?.trim() || "").replace(/\/+$/, "");
  if (url && isProduction && !/^https:\/\/[^\s#?]+$/.test(url)) throw new Error("AGENDA_PUBLIC_URL doit être une adresse https.");
  return { urlKey, feedSecret, publicUrl: url || null, fake: mode === "fake" };
}

/**
 * `DEPOT_PUBLIC_URL` + `DEPOT_LINK_SECRET` (≥ 32 octets) + `DEPOT_LINK_KEY_VERSION` (1 par défaut). En production,
 * l'un sans l'autre est refusé, et la page publique exige `TRUST_PROXY` (sinon les limites par adresse IP
 * s'appliqueraient au proxy). Le secret n'est jamais journalisé.
 */
export function loadDepot(env: NodeJS.ProcessEnv, isProduction: boolean): DepotLinkConfig | null {
  const url = env["DEPOT_PUBLIC_URL"]?.trim() || "";
  const secret = env["DEPOT_LINK_SECRET"] ?? "";
  if (!url && !secret) return null;
  if (!url || !secret) {
    if (isProduction) throw new Error("DEPOT_PUBLIC_URL et DEPOT_LINK_SECRET vont ensemble.");
    return null;
  }
  if (Buffer.byteLength(secret, "utf8") < 32) throw new Error("DEPOT_LINK_SECRET doit faire au moins 32 octets.");
  if (isProduction && !/^https:\/\/[^\s#?]+$/.test(url)) throw new Error("DEPOT_PUBLIC_URL doit être une adresse https.");
  if (isProduction && !/^\d+$/.test(env["TRUST_PROXY"] ?? "")) throw new Error("La page de dépôt exige TRUST_PROXY en production.");
  const kv = env["DEPOT_LINK_KEY_VERSION"]?.trim() || "1";
  if (!/^[1-9]\d{0,3}$/.test(kv)) throw new Error("DEPOT_LINK_KEY_VERSION doit être un entier positif.");
  return { publicUrl: url.replace(/\/+$/, ""), secret: Buffer.from(secret, "utf8"), keyVersion: Number(kv) };
}

/**
 * Lien de demande public (T4.1 étape 2, ADR-045) : `REQUEST_LINK_SECRET` (≥ 32 octets, différent de toute autre clé)
 * + adresse publique (`REQUEST_PUBLIC_URL`, sinon `DEPOT_PUBLIC_URL`). Absent = lien indisponible. En production :
 * adresse https et `TRUST_PROXY` exigés (limites par adresse IP). Le secret n'est jamais journalisé.
 */
export function loadRequestLink(env: NodeJS.ProcessEnv, isProduction: boolean): RequestLinkConfig | null {
  const secret = env["REQUEST_LINK_SECRET"] ?? "";
  if (!secret) return null;
  if (Buffer.byteLength(secret, "utf8") < 32) throw new Error("REQUEST_LINK_SECRET doit faire au moins 32 octets.");
  for (const other of ["DEPOT_LINK_SECRET", "AGENDA_FEED_SECRET", "AUTH_SECRET", "CALENDAR_URL_KEY", "INBOUND_ADDRESS_KEY", "SUPERPDP_TOKEN_KEY"]) {
    if ((env[other] ?? "").trim() === secret.trim()) throw new Error(`REQUEST_LINK_SECRET doit être différent de ${other}.`);
  }
  const url = (env["REQUEST_PUBLIC_URL"]?.trim() || env["DEPOT_PUBLIC_URL"]?.trim() || "").replace(/\/+$/, "");
  if (!url) {
    if (isProduction) throw new Error("REQUEST_LINK_SECRET demande une adresse publique (REQUEST_PUBLIC_URL ou DEPOT_PUBLIC_URL).");
    return null;
  }
  if (isProduction && !/^https:\/\/[^\s#?]+$/.test(url)) throw new Error("REQUEST_PUBLIC_URL doit être une adresse https.");
  if (isProduction && !/^\d+$/.test(env["TRUST_PROXY"] ?? "")) throw new Error("Le lien de demande exige TRUST_PROXY en production.");
  return { publicUrl: url, secret: Buffer.from(secret, "utf8") };
}

export function loadInbound(env: NodeJS.ProcessEnv, isProduction: boolean): InboundConfig | null {
  const domain = (env["INBOUND_DOMAIN"]?.trim() || "").toLowerCase().replace(/\.$/, "");
  const keyB64 = env["INBOUND_ADDRESS_KEY"]?.trim() || "";
  const token = env["BREVO_INBOUND_TOKEN"]?.trim() ?? "";
  if (!domain && !keyB64 && !token) return null;
  if (!domain || !keyB64 || !token) {
    if (isProduction) throw new Error("INBOUND_DOMAIN, INBOUND_ADDRESS_KEY et BREVO_INBOUND_TOKEN vont ensemble.");
    return null;
  }
  if (!/^(?=.{4,200}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(domain)) throw new Error("INBOUND_DOMAIN n'est pas un nom de domaine.");
  const addressKey = Buffer.from(keyB64, "base64");
  if (addressKey.length !== 32) throw new Error("INBOUND_ADDRESS_KEY doit faire 32 octets (en base64).");
  if (Buffer.byteLength(token, "utf8") < 32) throw new Error("BREVO_INBOUND_TOKEN doit faire au moins 32 octets.");
  for (const other of ["DEPOT_LINK_SECRET", "AGENDA_FEED_SECRET", "AUTH_SECRET", "CALENDAR_URL_KEY", "REQUEST_LINK_SECRET", "SUPERPDP_TOKEN_KEY"]) {
    const v = (env[other] ?? "").trim();
    if (v && (v === token.trim() || v === keyB64)) throw new Error(`INBOUND_ADDRESS_KEY et BREVO_INBOUND_TOKEN doivent être différents de ${other}.`);
  }
  if (token.trim() === keyB64) throw new Error("INBOUND_ADDRESS_KEY et BREVO_INBOUND_TOKEN doivent être différents.");
  return { domain, addressKey, webhookToken: Buffer.from(token, "utf8") };
}

/** Clé de développement du mode simulé seulement (aucune donnée réelle n'est chiffrée avec). */
const FAKE_EINVOICE_KEY = Buffer.alloc(32, 0x5a);

function loadEinvoice(env: NodeJS.ProcessEnv, isProduction: boolean): Config["einvoice"] {
  const mode = env["SUPERPDP_MODE"]?.trim() || "off";
  const dailyRaw = env["SUPERPDP_DAILY_ACTIVATIONS"]?.trim();
  const dailyActivations = dailyRaw && /^\d{1,4}$/.test(dailyRaw) ? Number(dailyRaw) : 20;
  if (mode === "off") return { mode, tokenKey: FAKE_EINVOICE_KEY, dailyActivations };
  if (mode === "fake") {
    if (isProduction) throw new Error("SUPERPDP_MODE=fake est interdit en production.");
    return { mode, tokenKey: FAKE_EINVOICE_KEY, dailyActivations };
  }
  if (mode !== "sandbox" && mode !== "production") throw new Error("SUPERPDP_MODE doit valoir fake, sandbox ou production.");
  if (mode === "sandbox" && isProduction) throw new Error("SUPERPDP_MODE=sandbox est interdit en production.");
  const clientId = env["SUPERPDP_CLIENT_ID"]?.trim();
  const clientSecret = env["SUPERPDP_CLIENT_SECRET"]?.trim();
  const redirectUri = env["SUPERPDP_REDIRECT_URI"]?.trim();
  const keyB64 = env["SUPERPDP_TOKEN_KEY"]?.trim();
  if (!clientId || !clientSecret || !redirectUri || !keyB64) {
    throw new Error("SUPERPDP_CLIENT_ID, SUPERPDP_CLIENT_SECRET, SUPERPDP_REDIRECT_URI et SUPERPDP_TOKEN_KEY sont obligatoires.");
  }
  if (!/^https:\/\/[^\s]+$/.test(redirectUri)) throw new Error("SUPERPDP_REDIRECT_URI doit être une adresse https.");
  const tokenKey = Buffer.from(keyB64, "base64");
  if (tokenKey.length !== 32) throw new Error("SUPERPDP_TOKEN_KEY doit faire 32 octets (en base64).");
  return { mode, clientId, clientSecret, redirectUri, tokenKey, dailyActivations };
}

/** Valeur factice de `.env.example` : interdite en production. */
export const DEV_AUTH_SECRET = "dev-uniquement-changer-en-production-32c";

/** Réservées aux services `migrate` et `ops` (T4.3 1a, ADR-047). */
export const OPS_ONLY_VARIABLES = ["ADMIN_DATABASE_URL", "POSTGRES_ADMIN_PASSWORD", "S3_ACCESS_KEY", "S3_SECRET_KEY", "BACKUP_RECIPIENTS"] as const;

/** Compte de démonstration de la relecture d'Apple (ADR-049) : `until` = dernier jour valable (`AAAA-MM-JJ`, heure de Paris). */
export interface ReviewDemo {
  email: string;
  code: string;
  until: string;
}

/** Durée maximale d'activation du compte de démonstration (accord de Nicolas, 16/12). */
export const REVIEW_DEMO_MAX_DAYS = 30;

/** Le code fixe ne vaut que jusqu'au jour `until` inclus, à l'heure de Paris. */
export function reviewDemoActive(demo: ReviewDemo, now: Date): boolean {
  return localDate(now, "FR_METRO") <= demo.until;
}

/**
 * `REVIEW_DEMO_EMAIL` + `REVIEW_DEMO_CODE` (6 chiffres, ni tous pareils ni à la suite) + `REVIEW_DEMO_UNTIL`
 * (`AAAA-MM-JJ`, au plus 30 jours après le démarrage) : les trois ou aucun. Une date déjà passée laisse l'API démarrer,
 * mais le code fixe ne sert plus (relecture Fable P3, accord de Nicolas).
 */
export function loadReviewDemo(env: NodeJS.ProcessEnv, now = new Date()): ReviewDemo | null {
  const rawEmail = env["REVIEW_DEMO_EMAIL"]?.trim() ?? "";
  const code = env["REVIEW_DEMO_CODE"]?.trim() ?? "";
  const until = env["REVIEW_DEMO_UNTIL"]?.trim() ?? "";
  if (!rawEmail && !code && !until) return null;
  if (!rawEmail || !code) throw new Error("REVIEW_DEMO_EMAIL, REVIEW_DEMO_CODE et REVIEW_DEMO_UNTIL vont ensemble.");
  if (!until) throw new Error("REVIEW_DEMO_UNTIL (dernier jour du compte de démonstration, AAAA-MM-JJ) est obligatoire.");
  const email = emailSchema.safeParse(rawEmail);
  if (!email.success) throw new Error("REVIEW_DEMO_EMAIL n'est pas une adresse valable.");
  if (!/^\d{6}$/.test(code) || /^(\d)\1{5}$/.test(code) || "0123456789".includes(code) || "9876543210".includes(code)) {
    throw new Error("REVIEW_DEMO_CODE doit faire 6 chiffres, ni tous pareils ni à la suite.");
  }
  let roundTrip = "";
  try {
    roundTrip = addDays(until, 0);
  } catch {
    roundTrip = "";
  }
  if (roundTrip !== until) throw new Error("REVIEW_DEMO_UNTIL doit être une vraie date au format AAAA-MM-JJ.");
  if (until > addDays(localDate(now, "FR_METRO"), REVIEW_DEMO_MAX_DAYS)) {
    throw new Error(`REVIEW_DEMO_UNTIL : ${REVIEW_DEMO_MAX_DAYS} jours au plus après aujourd'hui.`);
  }
  return { email: email.data, code, until };
}

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const isProduction = env["NODE_ENV"] === "production";
  // Coolify donne toutes les variables à tous les services : l'API et le worker refusent les accès d'exploitation
  // (administrateur de la base qui passe outre la séparation des entreprises, clés des sauvegardes). Vides : acceptés.
  if (isProduction) {
    for (const name of OPS_ONLY_VARIABLES) if (env[name]?.trim()) throw new Error(`${name} ne doit pas être donné à l'API ni au worker.`);
  }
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
  const einvoice = loadEinvoice(env, isProduction);
  return {
    einvoice,
    depot: loadDepot(env, isProduction),
    requestLink: loadRequestLink(env, isProduction),
    inbound: loadInbound(env, isProduction),
    agenda: loadAgenda(env, isProduction),
    sirene,
    ai: { llm, transcriber, documents },
    appDatabaseUrl,
    redisUrl,
    authSecret,
    brevoApiKey,
    emailFrom: env["EMAIL_FROM"] ?? "no-reply@timbak.local",
    reviewDemo: loadReviewDemo(env),
    feedbackTo: loadFeedbackTo(env),
    blockedEmails: loadBlockedEmails(env),
    adminNotifyEmail: loadAdminNotifyEmail(env),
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

/**
 * `FEEDBACK_TO_EMAIL` : vide = retours indisponibles. Une adresse mal écrite rend aussi les retours indisponibles, avec
 * un avertissement au démarrage (valeur jamais affichée) : une fonction annexe n'arrête pas la facturation ni le terrain.
 */
export function loadFeedbackTo(env: NodeJS.ProcessEnv, warn: (line: string) => void = (l) => console.warn(l)): string | null {
  const raw = env["FEEDBACK_TO_EMAIL"]?.trim() ?? "";
  if (!raw) return null;
  const email = emailSchema.safeParse(raw);
  if (!email.success) {
    warn("FEEDBACK_TO_EMAIL n'est pas une adresse valable : « Faire un retour » reste indisponible.");
    return null;
  }
  return email.data;
}

/**
 * `BLOCKED_EMAILS` : liste séparée par des virgules, majuscules et espaces ignorés. Vide = personne n'est suspendu.
 * Les valeurs ne sont jamais écrites dans le journal.
 */
export function loadBlockedEmails(env: NodeJS.ProcessEnv, warn: (line: string) => void = (l) => console.warn(l)): string[] {
  const entries = (env["BLOCKED_EMAILS"] ?? "")
    .split(",")
    .map((e) => normalizeEmail(e))
    .filter((e) => e.length > 0);
  const valid = entries.filter((e) => emailSchema.safeParse(e).success);
  // Une entrée illisible (point-virgule, guillemets…) ne bloquerait personne sans rien dire : on le signale.
  if (valid.length < entries.length) {
    warn(`${entries.length - valid.length} entrée(s) de BLOCKED_EMAILS illisible(s) : séparer les adresses par des virgules, sans guillemets.`);
  }
  return [...new Set(valid)];
}

/**
 * `ADMIN_NOTIFY_EMAIL` : vide = aucune alerte. Une adresse mal écrite désactive l'alerte avec un avertissement au
 * démarrage (valeur jamais affichée) : l'inscription ne dépend jamais de cette alerte.
 */
export function loadAdminNotifyEmail(env: NodeJS.ProcessEnv, warn: (line: string) => void = (l) => console.warn(l)): string | null {
  const raw = env["ADMIN_NOTIFY_EMAIL"]?.trim() ?? "";
  if (!raw) return null;
  const email = emailSchema.safeParse(raw);
  if (!email.success) {
    warn("ADMIN_NOTIFY_EMAIL n'est pas une adresse valable : l'alerte d'inscription est désactivée.");
    return null;
  }
  return email.data;
}

/** Plateforme de facture électronique selon la configuration ; `null` = fonction cachée (`off`). */
export function einvoicePlatformFor(config: Config): EInvoicePlatform | null {
  const c = config.einvoice;
  if (!("clientId" in c)) return c.mode === "fake" ? createFakeEInvoicePlatform({ demo: true }) : null;
  return createSuperPdpPlatform({ mode: c.mode, clientId: c.clientId, clientSecret: c.clientSecret, redirectUri: c.redirectUri });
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

/** Vocaux du terrain (worker, T3.2 étape 2) : même fournisseur ; en simulé, texte choisi par une marque dans le son. */
export function fieldTranscriberFor(config: Config): Transcriber | null {
  return config.ai.transcriber.mode === "fake" ? createFakeFieldTranscriber() : transcriberFor(config);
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
