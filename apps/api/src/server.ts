import Fastify, { type FastifyInstance } from "fastify";

export function buildServer(): FastifyInstance {
  const server = Fastify({ logger: false });

  server.get("/health", async () => ({ status: "ok" as const }));

  return server;
}
