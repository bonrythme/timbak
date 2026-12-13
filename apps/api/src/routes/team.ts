import type { Db } from "@timbak/db";
import type { FastifyInstance } from "fastify";

export function teamRoutes(_app: FastifyInstance, _deps: { db: Db; authSecret: string; now: () => Date }): void {
  // Tâche 6.
}
