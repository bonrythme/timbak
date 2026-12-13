import cors from "@fastify/cors";
import type { Db } from "@timbak/db";
import Fastify, { type FastifyInstance, type FastifyServerOptions } from "fastify";
import { registerAuth } from "./auth/plugin.js";
import type { Config } from "./config.js";
import type { EmailSender } from "./providers/email.js";
import { authRoutes } from "./routes/auth.js";
import { meRoutes } from "./routes/me.js";
import { teamRoutes } from "./routes/team.js";

export interface ServerDeps {
  db: Db;
  config: Pick<Config, "authSecret" | "appOrigins"> & Partial<Pick<Config, "trustProxy">>;
  email: EmailSender;
  now?: () => Date;
  logger?: FastifyServerOptions["logger"];
}

export function buildServer(deps: ServerDeps): FastifyInstance {
  const app = Fastify({ logger: deps.logger ?? false, trustProxy: deps.config.trustProxy ?? false });
  const now = deps.now ?? (() => new Date());

  void app.register(cors, {
    origin: deps.config.appOrigins,
    methods: ["GET", "POST"],
    allowedHeaders: ["authorization", "content-type"],
  });
  registerAuth(app, { db: deps.db, now });

  app.get("/health", { config: { access: "public" } }, async () => ({ status: "ok" as const }));
  authRoutes(app, { db: deps.db, authSecret: deps.config.authSecret, email: deps.email, now });
  meRoutes(app, { db: deps.db });
  teamRoutes(app, { db: deps.db, authSecret: deps.config.authSecret, now });

  return app;
}
