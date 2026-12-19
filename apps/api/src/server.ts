import cors from "@fastify/cors";
import type { Db, FolderStore } from "@timbak/db";
import type { Server } from "node:http";
import Fastify, { type FastifyError, type FastifyHttpOptions, type FastifyInstance, type FastifyReply, type FastifyServerOptions } from "fastify";
import type { ActionScheduler } from "./actions/scheduler.js";
import { catalogRoutes } from "./routes/catalog.js";
import { buildInvoicePdf } from "./pdf/invoice-pdf.js";
import { buildQuotePdf } from "./pdf/quote-pdf.js";
import { invoiceRoutes } from "./routes/invoices.js";
import { bankRoutes } from "./routes/bank.js";
import { analyticsRoutes } from "./routes/analytics.js";
import { expensesRoutes } from "./routes/expenses.js";
import { microRoutes } from "./routes/micro.js";
import { classeurRoutes } from "./routes/classeur.js";
import { exportRoutes } from "./routes/exports.js";
import { quoteRoutes } from "./routes/quotes.js";
import { documentRoutes } from "./routes/documents.js";
import { folderRoutes } from "./routes/folders.js";
import { DEPOT_CSP, depotRoutes } from "./routes/depot.js";
import { agendaFeedRoutes } from "./routes/agenda-feed.js";
import { requestLinkRoutes } from "./routes/request-link.js";
import { requestRoutes } from "./routes/requests.js";
import { INBOUND_WEBHOOK_PATH, inboundRoutes } from "./routes/inbound.js";
import { runRequestReading } from "./requests/read-job.js";
import type { RequestLinkConfig } from "./requests/link-token.js";
import type { RequestEnqueue } from "./requests/jobs.js";
import { homeRoutes } from "./routes/home.js";
import { planningRoutes } from "./routes/planning.js";
import type { CalendarEnqueue } from "./calendar/bull-calendar.js";
import { fakeFetcher, liveFetcher, refreshCalendar } from "./calendar/refresh.js";
import type { FolderEnqueue } from "./folders/jobs.js";
import type { DepotLinkConfig } from "./folders/depot-link.js";
import { quoteDictationRoutes } from "./routes/quote-dictation.js";
import type { Llm } from "./providers/llm.js";
import type { Transcriber } from "./providers/transcriber.js";
import type { FieldEnqueue } from "./field-ai/jobs.js";
import { aiBudgetRoutes } from "./routes/ai-budget.js";
import { createBlockList } from "./auth/blocked.js";
import { registerAuth } from "./auth/plugin.js";
import { loadAgenda, type AgendaConfig, type Config, type InboundConfig } from "./config.js";
import type { DocumentReader } from "./providers/document-reader.js";
import type { EmailSender } from "./providers/email.js";
import type { CompanyDirectory } from "./providers/sirene.js";
import { actionRoutes } from "./routes/actions.js";
import { authRoutes } from "./routes/auth.js";
import { memoryImportRoutes } from "./routes/memory-import.js";
import { meRoutes } from "./routes/me.js";
import { feedbackRoutes } from "./routes/feedback.js";
import { onboardingRoutes } from "./routes/onboarding.js";
import { signatureRoutes } from "./routes/signature.js";
import { taxRateRoutes } from "./routes/tax-rates.js";
import { teamRoutes } from "./routes/team.js";
import { missionRoutes } from "./routes/missions.js";
import { fieldRoutes } from "./routes/field.js";
import { einvoiceRoutes, receivedInvoiceRoutes, redactUrl } from "./routes/einvoice.js";
import type { EInvoicePlatform } from "./providers/einvoice.js";
import type { EinvoiceQueue } from "./einvoice/bull-einvoice.js";

export interface ServerDeps {
  db: Db;
  config: Pick<Config, "authSecret" | "appOrigins"> & Partial<Pick<Config, "trustProxy" | "reviewDemo" | "feedbackTo" | "blockedEmails" | "adminNotifyEmail">>;
  email: EmailSender;
  directory: CompanyDirectory;
  /** Réveils différés des actions validées (BullMQ en production, mémoire dans les tests). */
  scheduler: ActionScheduler;
  /** Lecture de document pour l'import de factures (ADR-024) ; absent = import indisponible. */
  documentReader?: DocumentReader | null;
  /** Dictée d'un devis (T2.2 étape 2) : absents = dictée indisponible. */
  llm?: Llm | null;
  transcriber?: Transcriber | null;
  /** File « terrain » (T3.2 étape 2, ADR-040). */
  fieldEnqueue?: FieldEnqueue | null;
  /** Factures électroniques (T2.4 étape 3a) : plateforme absente = fonction cachée. */
  einvoice?: { platform: EInvoicePlatform | null; tokenKey: Buffer; dailyActivations: number; queue?: EinvoiceQueue | null };
  /** Lien de dépôt des dossiers (T3.3, ADR-042) : absent = lien indisponible. */
  depot?: DepotLinkConfig | null;
  /** Lien de demande public (T4.1 étape 2, ADR-045) : absent = lien indisponible. */
  requestLink?: RequestLinkConfig | null;
  /** Adresse de transfert des emails (T4.1 PR 2b, ADR-045) ; absente = indisponible. */
  inbound?: InboundConfig | null;
  /** Lecture des demandes par l'assistant (BullMQ) ; absente = rattrapage plus tard. */
  requestEnqueue?: RequestEnqueue | null;
  /** Planning (T4.1, ADR-044) : clés des agendas, adresse publique du flux. Absent : clés de développement. */
  agenda?: AgendaConfig;
  /** Lecture d'un agenda en file (BullMQ). Absent : lecture faite sur place, sans attendre (tests). */
  calendarEnqueue?: CalendarEnqueue | null;
  /** Avis automatique sur les pièces déposées (T3.3, ADR-042) : absent = pas d'avis. */
  folderEnqueue?: FolderEnqueue | null;
  /** Plafond du ZIP « Pour mon comptable » (ADR-043), 300 Mo par défaut ; réglable pour les tests. */
  exportMaxBytes?: number;
  /** Lecture des fichiers de dossiers pendant l'export (tests : lecture lente pour couper au milieu). */
  exportStore?: FolderStore;
  now?: () => Date;
  logger?: FastifyServerOptions["logger"];
}

/**
 * Requête journalisée sans rien de sensible : le modèle de la route (`/depot/pieces/:pieceId`), jamais l'adresse
 * brute (un jeton glissé dans l'adresse ou la chaîne de requête n'est pas recopié) ; adresse inconnue → masquée.
 * Aucun en-tête n'est journalisé (`X-Depot-Token`, `X-Demande-Token`, `Authorization`).
 */
const reqSerializer = (req: { method: string; url: string; ip: string; routeOptions?: { url?: string | undefined } }) => {
  const route = req.routeOptions?.url;
  return { method: req.method, url: route ? redactUrl(route) : "[adresse inconnue]", remoteAddress: req.ip };
};

/** Filet en plus du sérialiseur : en-têtes sensibles masqués s'ils étaient un jour journalisés. */
const REDACTED = ['req.headers["x-depot-token"]', 'req.headers["x-demande-token"]', "req.headers.authorization", 'headers["x-depot-token"]', 'headers["x-demande-token"]', "headers.authorization"];

/** Pages publiques sans session : mêmes en-têtes de sécurité sur toutes leurs réponses, erreurs comprises. */
const isPublicPage = (url: string) => url.startsWith("/depot") || url.startsWith("/agenda/") || url === "/demande" || url.startsWith("/demande/") || url.startsWith("/demande?") || url.startsWith("/demande#");

export function buildServer(deps: ServerDeps): FastifyInstance {
  // Faire confiance à exactement N proxys (1 derrière Coolify), jamais à toute la chaîne X-Forwarded-For.
  const hops = deps.config.trustProxy ?? false;
  const options: FastifyHttpOptions<Server> = {
    logger:
      deps.logger && typeof deps.logger === "object"
        ? { ...deps.logger, serializers: { ...deps.logger.serializers, req: reqSerializer }, redact: { paths: REDACTED, censor: "[masqué]" } }
        : deps.logger === true
          ? { serializers: { req: reqSerializer }, redact: { paths: REDACTED, censor: "[masqué]" } }
          : false,
    trustProxy: hops === false ? false : (_address: string, hop: number) => hop < hops,
    // Adresse mal encodée (`%zz`) : Fastify répondrait en recopiant le chemin, donc un jeton éventuel (T4.3, ADR-047).
    // Réponse générique, et une ligne de journal sans l'adresse.
    frameworkErrors: (error, request, rawReply) => {
      const reply = rawReply as unknown as FastifyReply;
      request.log.info({ code: error.code }, "requête refusée avant la route");
      if (isPublicPage(request.url)) void reply.header("x-robots-tag", "noindex, nofollow").header("referrer-policy", "no-referrer").header("cache-control", "no-store").header("x-content-type-options", "nosniff");
      void reply.code(400).send({ error: "DONNEES_INVALIDES" });
    },
  };
  const app: FastifyInstance = Fastify(options);
  const now = deps.now ?? (() => new Date());

  void app.register(cors, {
    origin: deps.config.appOrigins,
    // DELETE : retrait d'une dépense ou d'un rapprochement (Mes frais), relecture Fable de la PR 1c.
    methods: ["GET", "POST", "PUT", "DELETE"],
    // En-têtes des envois terrain (ajustement 2 de Nicolas).
    allowedHeaders: ["authorization", "content-type", "x-audio-seconds", "x-report-id", "x-captured-at", "x-duration-ms", "x-document-title", "x-client-id"],
    // T3.2 : l'appareil lit la pause demandée après un 429.
    exposedHeaders: ["retry-after"],
  });
  const blocked = createBlockList(deps.config.blockedEmails ?? []);
  if (!blocked.empty) app.log.warn(`${blocked.size} accès suspendu(s) par BLOCKED_EMAILS`);
  registerAuth(app, { db: deps.db, now, blocked });

  // Aucune erreur interne (requête SQL, paramètres, pile d'appels) ne part vers le client ni dans les journaux.
  app.setErrorHandler((error: FastifyError, request, reply) => {
    const status = typeof error.statusCode === "number" && error.statusCode < 500 ? error.statusCode : 500;
    // Pages publiques (dépôt T3.3, demande T4.1) : mêmes en-têtes que la page, y compris sur une erreur interne.
    if (isPublicPage(request.url)) {
      void reply
        .header("x-robots-tag", "noindex, nofollow")
        .header("referrer-policy", "no-referrer")
        .header("cache-control", "no-store")
        .header("x-content-type-options", "nosniff")
        .header("content-security-policy", DEPOT_CSP);
    }
    // Appel de Brevo : corps trop gros ou illisible → 200 (rien n'est écrit ; un autre code ferait abandonner ou
    // réessayer Brevo pour rien). Seule une panne répond 429, depuis la route.
    if (status < 500 && request.url.split("?")[0] === INBOUND_WEBHOOK_PATH) {
      request.log.warn({ status }, "email reçu : corps refusé");
      return reply.code(200).send({ ok: true });
    }
    if (status >= 500) {
      const cause = (error as { cause?: { code?: unknown } }).cause;
      request.log.error({ errorName: error.name, sqlState: typeof cause?.code === "string" ? cause.code : undefined }, "erreur interne");
      return reply.code(500).send({ error: "ERREUR" });
    }
    // Enregistrement vocal au-delà de la taille permise : même message que la durée dépassée.
    if (status === 413 && request.url.startsWith("/quotes/dictation/audio")) return reply.code(413).send({ error: "TROP_LONG" });
    // Photo ou vocal au-delà du plafond de son type (T3.1).
    if (status === 413 && /^\/missions\/[^/]+\/reports/.test(request.url)) return reply.code(413).send({ error: "TROP_GROS" });
    if (isPublicPage(request.url)) {
      if (status === 413) return reply.code(413).send({ error: "TROP_GROS" });
      if (status === 415) return reply.code(415).send({ error: "FICHIER_INVALIDE" });
    }
    // PDF à signer au-delà de 10 Mo (T3.3).
    if (status === 413 && request.url.split("?")[0] === "/documents") return reply.code(413).send({ error: "TROP_GROS" });
    return reply.code(status).send({ error: "DONNEES_INVALIDES" });
  });

  // Adresse inconnue : 404 sans journaliser l'adresse (un jeton peut s'y trouver).
  app.setNotFoundHandler((request, reply) => {
    if (isPublicPage(request.url)) {
      void reply
        .header("x-robots-tag", "noindex, nofollow")
        .header("referrer-policy", "no-referrer")
        .header("cache-control", "no-store")
        .header("x-content-type-options", "nosniff")
        .header("content-security-policy", DEPOT_CSP);
    }
    return reply.code(404).send({ error: "INTROUVABLE" });
  });

  app.get("/health", { config: { access: "public" } }, async () => ({ status: "ok" as const }));
  authRoutes(app, {
    db: deps.db,
    authSecret: deps.config.authSecret,
    email: deps.email,
    now,
    reviewDemo: deps.config.reviewDemo ?? null,
    blocked,
    adminNotifyEmail: deps.config.adminNotifyEmail ?? null,
  });
  meRoutes(app, { db: deps.db });
  feedbackRoutes(app, { db: deps.db, email: deps.email, to: deps.config.feedbackTo ?? null, now });
  teamRoutes(app, { db: deps.db, authSecret: deps.config.authSecret, now });
  taxRateRoutes(app, { db: deps.db });
  onboardingRoutes(app, { db: deps.db, directory: deps.directory, now, memoryImport: Boolean(deps.documentReader) });
  memoryImportRoutes(app, { db: deps.db, reader: deps.documentReader ?? null, now });
  signatureRoutes(app, { db: deps.db, now });
  actionRoutes(app, { db: deps.db, scheduler: deps.scheduler, now, depot: deps.depot ?? null });
  aiBudgetRoutes(app, { db: deps.db, now });
  catalogRoutes(app, { db: deps.db, now });
  quoteRoutes(app, { db: deps.db, now, buildPdf: buildQuotePdf });
  classeurRoutes(app, { db: deps.db, now });
  exportRoutes(app, { db: deps.db, now, ...(deps.exportMaxBytes === undefined ? {} : { maxBytes: deps.exportMaxBytes }), ...(deps.exportStore ? { store: deps.exportStore } : {}) });
  invoiceRoutes(app, {
    db: deps.db,
    now,
    buildPdf: buildInvoicePdf,
    einvoice: { platform: deps.einvoice?.platform ?? null, tokenKey: deps.einvoice?.tokenKey ?? Buffer.alloc(32, 0x5a), queue: deps.einvoice?.queue ?? null },
  });
  microRoutes(app, { db: deps.db, now });
  analyticsRoutes(app, { db: deps.db, now, llm: deps.llm ?? null });
  expensesRoutes(app, { db: deps.db, now });
  missionRoutes(app, { db: deps.db, now, fieldEnqueue: deps.fieldEnqueue ?? null, folderEnqueue: deps.folderEnqueue ?? null });
  fieldRoutes(app, { db: deps.db, now, fieldEnqueue: deps.fieldEnqueue ?? null });
  bankRoutes(app, { db: deps.db, now, reader: deps.documentReader ?? null });
  const einvoiceDeps = {
    db: deps.db,
    now,
    platform: deps.einvoice?.platform ?? null,
    tokenKey: deps.einvoice?.tokenKey ?? Buffer.alloc(32, 0x5a),
    dailyActivations: deps.einvoice?.dailyActivations ?? 20,
    queue: deps.einvoice?.queue ?? null,
  };
  einvoiceRoutes(app, einvoiceDeps);
  receivedInvoiceRoutes(app, einvoiceDeps);
  documentRoutes(app, { db: deps.db, now });
  folderRoutes(app, { db: deps.db, now, depot: deps.depot ?? null, folderEnqueue: deps.folderEnqueue ?? null });
  depotRoutes(app, { db: deps.db, now, depot: deps.depot ?? null, folderEnqueue: deps.folderEnqueue ?? null });
  // Sans file (tests, développement sans Redis) : lecture faite sur place, sans attendre, si l'assistant est configuré.
  const llm = deps.llm ?? null;
  const inlineRead: RequestEnqueue | null = llm
    ? async (job) => void runRequestReading({ db: deps.db, now, llm }, job).catch(() => app.log.warn("demande_lecture_erreur"))
    : null;
  const requestEnqueue = deps.requestEnqueue ?? inlineRead;
  requestLinkRoutes(app, { db: deps.db, now, requestLink: deps.requestLink ?? null, requestEnqueue });
  requestRoutes(app, { db: deps.db, now, requestEnqueue });
  inboundRoutes(app, { db: deps.db, now, inbound: deps.inbound ?? null, requestEnqueue });
  const agenda = deps.agenda ?? loadAgenda({}, false);
  agendaFeedRoutes(app, { db: deps.db, now, agenda });
  const inlineRefresh: CalendarEnqueue = async (orgId, sourceId) => {
    const fetcher = agenda.fake ? fakeFetcher(now) : liveFetcher();
    void refreshCalendar({ db: deps.db, urlKey: agenda.urlKey, fetcher, now }, orgId, sourceId).catch(() => app.log.warn("agenda_lecture_erreur"));
  };
  planningRoutes(app, { db: deps.db, now, agenda, calendarEnqueue: deps.calendarEnqueue ?? inlineRefresh });
  quoteDictationRoutes(app, { db: deps.db, now, llm: deps.llm ?? null, transcriber: deps.transcriber ?? null });
  homeRoutes(app, { db: deps.db, now });

  return app;
}
