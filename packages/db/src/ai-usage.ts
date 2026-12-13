import { and, eq, gte, sql } from "drizzle-orm";
import type { Tx } from "./org-context.js";
import { aiUsage, users } from "./schema/index.js";

export type AiUsageRow = typeof aiUsage.$inferSelect;
export interface AiUsageInput {
  orgId: string;
  provider: "MISTRAL" | "GLADIA";
  model: string;
  task: string;
  inputTokens: number;
  outputTokens: number;
  audioSeconds: number;
  /** Pages lues (lecture de document) ; 0 par défaut. */
  pages?: number;
  priceVersion: string;
}

/** Enregistre une consommation (contexte `SYSTEM` : la base refuse tout autre rôle). */
export async function recordAiUsage(tx: Tx, row: AiUsageInput): Promise<void> {
  await tx.insert(aiUsage).values({
    organizationId: row.orgId,
    provider: row.provider,
    model: row.model,
    task: row.task,
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    audioSeconds: row.audioSeconds,
    pages: row.pages ?? 0,
    priceVersion: row.priceVersion,
  });
}

/** Consommations de l'entreprise courante depuis `since` (RLS : dirigeant ou tâches de fond). */
export async function listAiUsageSince(tx: Tx, since: Date): Promise<AiUsageRow[]> {
  return tx.select().from(aiUsage).where(gte(aiUsage.createdAt, since));
}

/** Salariés terrain actifs de l'entreprise courante (plafond ADR-011 : 300 + 100 × ce nombre). */
export async function countActiveFieldUsers(tx: Tx): Promise<number> {
  const [r] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(users)
    .where(and(eq(users.role, "FIELD"), eq(users.status, "ACTIVE")));
  return r?.n ?? 0;
}
