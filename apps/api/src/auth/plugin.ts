import type { Db, Role } from "@timbak/db";
import { resolveSession } from "@timbak/db";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { createBlockList, isSuspended, SUSPENDED, type BlockList } from "./blocked.js";
import { sha256Token } from "./crypto.js";

export const SESSION_DAYS = 90;
export const DAY_MS = 24 * 60 * 60 * 1000;

export type Access = { access: "public" } | { access: "auth"; roles: Role[] };

export interface AuthContext {
  sessionId: string;
  userId: string;
  orgId: string;
  role: Role;
  displayName: string;
}

declare module "fastify" {
  interface FastifyContextConfig {
    access?: Access["access"];
    roles?: Role[];
  }
  interface FastifyRequest {
    auth: AuthContext | null;
  }
}

/** Contexte authentifié d'une route `auth` (le preHandler garantit sa présence). */
export function authOf(request: FastifyRequest): AuthContext {
  if (!request.auth) throw new Error("Route authentifiée sans contexte : configuration incorrecte.");
  return request.auth;
}

/**
 * Refus par défaut : toute route doit déclarer `config.access` ("public" ou "auth" + rôles),
 * sinon le serveur refuse de démarrer. Les routes "auth" exigent un jeton de session valide.
 */
export function registerAuth(app: FastifyInstance, deps: { db: Db; now: () => Date; blocked?: BlockList }): void {
  const blocked = deps.blocked ?? createBlockList();
  app.decorateRequest("auth", null);

  app.addHook("onRoute", (route) => {
    // Seule exception : la réponse de pré-vol CORS (OPTIONS) ajoutée par @fastify/cors, qui ne renvoie aucune donnée.
    if (route.method === "OPTIONS") return;
    const cfg = route.config as { access?: string; roles?: Role[] } | undefined;
    if (cfg?.access === "public") return;
    if (cfg?.access === "auth" && Array.isArray(cfg.roles) && cfg.roles.length > 0) return;
    throw new Error(`Route ${String(route.method)} ${route.url} sans règle d'accès (config.access).`);
  });

  // `onRequest` : la session est vérifiée avant de lire le corps (un appel anonyme ne fait rien charger en mémoire).
  app.addHook("onRequest", async (request: FastifyRequest, reply: FastifyReply) => {
    const cfg = request.routeOptions.config as { access?: string; roles?: Role[] };
    if (cfg.access === "public" || request.method === "OPTIONS" || request.is404) return;
    const header = request.headers.authorization ?? "";
    const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(header);
    if (!match?.[1]) return reply.code(401).send({ error: "NON_CONNECTE" });
    const now = deps.now();
    const session = await resolveSession(deps.db, {
      tokenHash: sha256Token(match[1]),
      now,
      extendTo: new Date(now.getTime() + SESSION_DAYS * DAY_MS),
    });
    if (!session) return reply.code(401).send({ error: "NON_CONNECTE" });
    // Accès suspendu (BLOCKED_EMAILS) : refusé même avec une session encore valide, avant tout autre contrôle.
    if (await isSuspended(deps.db, blocked, session)) return reply.code(403).send(SUSPENDED);
    if (!cfg.roles?.includes(session.role)) return reply.code(403).send({ error: "ACCES_REFUSE" });
    request.auth = session;
  });
}
