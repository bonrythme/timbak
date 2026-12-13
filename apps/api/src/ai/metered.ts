import { countActiveFieldUsers, listAiUsageSince, recordAiUsage, withOrgContext, type Db, type Tx } from "@timbak/db";
import { budgetStatus, CURRENT_PRICE_VERSION, mayRun, monthlyCapCentimes, monthStart, usageCostMillicentimes, type BudgetStatus } from "@timbak/shared";
import type { DocumentReader, DocumentReadRequest, DocumentReadResult } from "../providers/document-reader.js";
import type { Llm, LlmRequest, LlmResult } from "../providers/llm.js";
import type { TranscribeRequest, TranscribeResult, Transcriber } from "../providers/transcriber.js";

/**
 * Compteur de l'assistant (T1.3, ADR-011, ADR-023) : tout appel passe par ici. Le budget est vérifié **avant**
 * l'appel (une tâche facultative est refusée à 100 %, une tâche essentielle jamais), la consommation est enregistrée après.
 */
export interface MeteredDeps {
  db: Db;
  now: () => Date;
  /** Journal d'exploitation : identifiants et codes seulement, jamais de contenu. */
  log?: (event: string, fields: Record<string, string | number>) => void;
}
export interface MeteredRun {
  orgId: string;
  task: { name: string; essential: boolean };
}

/** Budget du mois de l'entreprise déclarée dans la transaction (dirigeant ou tâche de fond : la base refuse les autres). */
export async function computeBudget(tx: Tx, now: Date): Promise<BudgetStatus> {
  const rows = await listAiUsageSince(tx, monthStart(now));
  const used = rows.reduce((sum, r) => sum + usageCostMillicentimes(r), 0);
  return budgetStatus({ usedMillicentimes: used, capCentimes: monthlyCapCentimes(await countActiveFieldUsers(tx)) });
}

export async function getBudget(db: Db, orgId: string, now: Date): Promise<BudgetStatus> {
  return withOrgContext(db, { orgId, role: "SYSTEM" }, (tx) => computeBudget(tx, now));
}

async function allowed(deps: MeteredDeps, run: MeteredRun): Promise<boolean> {
  if (run.task.essential) return true; // Jamais bloqué : pas même besoin de lire le budget.
  return mayRun((await getBudget(deps.db, run.orgId, deps.now())).state, false);
}

/**
 * Un compteur en panne ne doit pas jeter un résultat déjà payé (une remontée terrain perdue) : l'échec est signalé
 * au journal d'exploitation, sans contenu, et le résultat est rendu quand même.
 */
async function record(deps: MeteredDeps, run: MeteredRun, row: { provider: "MISTRAL" | "GLADIA"; model: string; inputTokens: number; outputTokens: number; audioSeconds: number; pages?: number }) {
  try {
    await withOrgContext(deps.db, { orgId: run.orgId, role: "SYSTEM" }, (tx) =>
      recordAiUsage(tx, { orgId: run.orgId, task: run.task.name, priceVersion: CURRENT_PRICE_VERSION, ...row }),
    );
  } catch {
    (deps.log ?? ((e, f) => console.warn(JSON.stringify({ e, ...f }))))("assistant", { anomalie: "compteur non enregistré", task: run.task.name, provider: row.provider });
  }
}

export type MeteredLlmResult = LlmResult | { ok: false; reason: "BUDGET" };

export function meteredLlm(deps: MeteredDeps & { llm: Llm }, run: MeteredRun): { complete(req: LlmRequest): Promise<MeteredLlmResult> } {
  return {
    async complete(req) {
      if (!(await allowed(deps, run))) return { ok: false, reason: "BUDGET" };
      const r = await deps.llm.complete(req);
      const usage = r.usage;
      if (usage) await record(deps, run, { provider: "MISTRAL", model: deps.llm.model, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, audioSeconds: 0 });
      return r;
    },
  };
}

export type MeteredTranscribeResult = TranscribeResult | { ok: false; reason: "BUDGET" };

export function meteredTranscriber(deps: MeteredDeps & { transcriber: Transcriber }, run: MeteredRun): { transcribe(req: TranscribeRequest): Promise<MeteredTranscribeResult> } {
  return {
    async transcribe(req) {
      if (!(await allowed(deps, run))) return { ok: false, reason: "BUDGET" };
      const r = await deps.transcriber.transcribe(req);
      if (r.audioSeconds) await record(deps, run, { provider: "GLADIA", model: deps.transcriber.model, inputTokens: 0, outputTokens: 0, audioSeconds: r.audioSeconds });
      return r;
    },
  };
}

export type MeteredDocumentReadResult = DocumentReadResult | { ok: false; reason: "BUDGET" };

/** Lecture de document comptée en pages (ADR-024) ; une réponse illisible déjà facturée est comptée aussi. */
export function meteredDocumentReader(deps: MeteredDeps & { reader: DocumentReader }, run: MeteredRun): { read(req: DocumentReadRequest): Promise<MeteredDocumentReadResult> } {
  return {
    async read(req) {
      if (!(await allowed(deps, run))) return { ok: false, reason: "BUDGET" };
      const r = await deps.reader.read(req);
      if (r.pages) await record(deps, run, { provider: "MISTRAL", model: deps.reader.model, inputTokens: 0, outputTokens: 0, audioSeconds: 0, pages: r.pages });
      return r;
    },
  };
}
