import cors from "@fastify/cors";
import type { Db } from "@timbak/db";
import type { Server } from "node:http";
import Fastify, { type FastifyError, type FastifyHttpOptions, type FastifyInstance, type FastifyServerOptions } from "fastify";
import type { ActionScheduler } from "./actions/scheduler.js";
import { catalogRoutes } from "./routes/catalog.js";
import { buildInvoicePdf } from "./pdf/invoice-pdf.js";
import { buildQuotePdf } from "./pdf/quote-pdf.js";
import { invoiceRoutes } from "./routes/invoices.js";
import { bankRoutes } from "./routes/bank.js";
import { analyticsRoutes } from "./routes/analytics.js";
import { expensesRoutes } from "./routes/expenses.js";
import { microRoutes } from "./routes/micro.js";
import { quoteRoutes } from "./routes/quotes.js";
import { documentRoutes } from "./routes/documents.js";
import { folderRoutes } from "./routes/folders.js";
import type { DepotLinkConfig } from "./folders/depot-link.js";
import { quoteDictationRoutes } from "./routes/quote-dictation.js";
import type { Llm } from "./providers/llm.js";
import type { Transcriber } from "./providers/transcriber.js";
import type { FieldEnqueue } from "./field-ai/jobs.js";
import { aiBudgetRoutes } from "./routes/ai-budget.js";
import { registerAuth } from "./auth/plugin.js";
import type { Config } from "./config.js";
import type { DocumentReader } from "./providers/document-reader.js";
import type { EmailSender } from "./providers/email.js";
import type { CompanyDirectory } from "./providers/sirene.js";
import { actionRoutes } from "./routes/actions.js";
import { authRoutes } from "./routes/auth.js";
import { memoryImportRoutes } from "./routes/memory-import.js";
import { meRoutes } from "./routes/me.js";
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
  config: Pick<Config, "authSecret" | "appOrigins"> & Partial<Pick<Config, "trustProxy">>;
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
  now?: () => Date;
  logger?: FastifyServerOptions["logger"];
}

/** Requête journalisée sans chaîne de requête sensible (retour d'inscription : `code`, `state`). */
const reqSerializer = (req: { method: string; url: string; ip: string }) => ({ method: req.method, url: redactUrl(req.url), remoteAddress: req.ip });

export function buildServer(deps: ServerDeps): FastifyInstance {
  // Faire confiance à exactement N proxys (1 derrière Coolify), jamais à toute la chaîne X-Forwarded-For.
  const hops = deps.config.trustProxy ?? false;
  const options: FastifyHttpOptions<Server> = {
    logger: deps.logger && typeof deps.logger === "object" ? { ...deps.logger, serializers: { ...deps.logger.serializers, req: reqSerializer } } : deps.logger === true ? { serializers: { req: reqSerializer } } : false,
    trustProxy: hops === false ? false : (_address: string, hop: number) => hop < hops,
  };
  const app: FastifyInstance = Fastify(options);
  const now = deps.now ?? (() => new Date());

  void app.register(cors, {
    origin: deps.config.appOrigins,
    methods: ["GET", "POST", "PUT"],
    // En-têtes des envois terrain (ajustement 2 de Nicolas).
    allowedHeaders: ["authorization", "content-type", "x-audio-seconds", "x-report-id", "x-captured-at", "x-duration-ms", "x-document-title", "x-client-id"],
    // T3.2 : l'appareil lit la pause demandée après un 429.
    exposedHeaders: ["retry-after"],
  });
  registerAuth(app, { db: deps.db, now });

  // Aucune erreur interne (requête SQL, paramètres, pile d'appels) ne part vers le client ni dans les journaux.
  app.setErrorHandler((error: FastifyError, request, reply) => {
    const status = typeof error.statusCode === "number" && error.statusCode < 500 ? error.statusCode : 500;
    if (status >= 500) {
      const cause = (error as { cause?: { code?: unknown } }).cause;
      request.log.error({ errorName: error.name, sqlState: typeof cause?.code === "string" ? cause.code : undefined }, "erreur interne");
      return reply.code(500).send({ error: "ERREUR" });
    }
    // Enregistrement vocal au-delà de la taille permise : même message que la durée dépassée.
    if (status === 413 && request.url.startsWith("/quotes/dictation/audio")) return reply.code(413).send({ error: "TROP_LONG" });
    // Photo ou vocal au-delà du plafond de son type (T3.1).
    if (status === 413 && /^\/missions\/[^/]+\/reports/.test(request.url)) return reply.code(413).send({ error: "TROP_GROS" });
    // PDF à signer au-delà de 10 Mo (T3.3).
    if (status === 413 && request.url.split("?")[0] === "/documents") return reply.code(413).send({ error: "TROP_GROS" });
    return reply.code(status).send({ error: "DONNEES_INVALIDES" });
  });

  app.get("/health", { config: { access: "public" } }, async () => ({ status: "ok" as const }));
  authRoutes(app, { db: deps.db, authSecret: deps.config.authSecret, email: deps.email, now });
  meRoutes(app, { db: deps.db });
  teamRoutes(app, { db: deps.db, authSecret: deps.config.authSecret, now });
  taxRateRoutes(app, { db: deps.db });
  onboardingRoutes(app, { db: deps.db, directory: deps.directory, now, memoryImport: Boolean(deps.documentReader) });
  memoryImportRoutes(app, { db: deps.db, reader: deps.documentReader ?? null, now });
  signatureRoutes(app, { db: deps.db, now });
  actionRoutes(app, { db: deps.db, scheduler: deps.scheduler, now, depot: deps.depot ?? null });
  aiBudgetRoutes(app, { db: deps.db, now });
  catalogRoutes(app, { db: deps.db, now });
  quoteRoutes(app, { db: deps.db, now, buildPdf: buildQuotePdf });
  invoiceRoutes(app, {
    db: deps.db,
    now,
    buildPdf: buildInvoicePdf,
    einvoice: { platform: deps.einvoice?.platform ?? null, tokenKey: deps.einvoice?.tokenKey ?? Buffer.alloc(32, 0x5a), queue: deps.einvoice?.queue ?? null },
  });
  microRoutes(app, { db: deps.db, now });
  analyticsRoutes(app, { db: deps.db, now, llm: deps.llm ?? null });
  expensesRoutes(app, { db: deps.db, now });
  missionRoutes(app, { db: deps.db, now, fieldEnqueue: deps.fieldEnqueue ?? null });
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
  folderRoutes(app, { db: deps.db, now, depot: deps.depot ?? null });
  quoteDictationRoutes(app, { db: deps.db, now, llm: deps.llm ?? null, transcriber: deps.transcriber ?? null });

  return app;
}
