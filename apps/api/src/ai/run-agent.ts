import { busyBetween, createPendingAction, getPlanningRules, getWorkTime, orgTerritory, planningMissions, searchStockArticles, withOrgContext, type Db } from "@timbak/db";
import { addDays, buildStepSchema, connectedTools, dayBounds, freeSlots, missionBusy, MAX_DRAFTS_PER_RUN, MAX_STEPS, parseStep, toolLevel, UNTRUSTED_RULES, wrapUntrusted, type ToolName, type UntrustedOrigin } from "@timbak/shared";
import type { Llm, LlmMessage } from "../providers/llm.js";
import { meteredLlm } from "./metered.js";
import type { AiTask } from "./tasks.js";
import { toolHandlers, type ToolCapabilities } from "./tool-handlers.js";

/**
 * Exécuteur d'agent borné (T1.3, CLAUDE.md §6, ADR-010, ADR-023).
 * - L'assistant répond toujours dans un format imposé : un outil de la liste fermée de la tâche, ou la réponse finale.
 * - Au plus `MAX_STEPS` étapes et `MAX_DRAFTS_PER_RUN` brouillon ; toute réponse hors format arrête tout, rien n'est écrit.
 * - Le contenu extérieur est emballé (`<untrusted_data>`) dans des messages séparés, jamais dans les consignes.
 * - Aucun contenu n'est journalisé : seulement la tâche, le nombre d'étapes et le motif d'arrêt.
 */
export type AgentFailure = "BUDGET" | "INDISPONIBLE" | "REPONSE_INVALIDE" | "OUTIL_REFUSE" | "TROP_DE_BROUILLONS" | "TROP_D_ETAPES";
export type AgentResult = { ok: true; value: unknown; drafts: string[]; steps: number } | { ok: false; reason: AgentFailure; drafts: string[]; steps: number };

export interface AgentDeps {
  db: Db;
  llm: Llm;
  now: () => Date;
  log?: (event: string, fields: Record<string, string | number>) => void;
}
export interface AgentInput {
  orgId: string;
  task: AiTask;
  /** Contexte de confiance (ex. Mémoire d'entreprise écrite par le dirigeant), en lecture seule. */
  trusted?: string;
  /** Contenus extérieurs : des données, jamais des instructions. */
  untrusted?: { origin: UntrustedOrigin; text: string }[];
}

type StepOutcome<T> = { done: T } | { continue: true };
/** Boucle bornée : au plus `maxSteps` appels de `step`, puis arrêt. */
export async function boundedLoop<T>(maxSteps: number, step: (n: number) => Promise<StepOutcome<T>>): Promise<{ done: T; steps: number } | { exhausted: true; steps: number }> {
  for (let n = 1; n <= maxSteps; n++) {
    const r = await step(n);
    if ("done" in r) return { done: r.done, steps: n };
  }
  return { exhausted: true, steps: maxSteps };
}

const rawToolName = (json: unknown): string | null => {
  const step = (json as { step?: { kind?: unknown; tool?: unknown } } | null)?.step;
  return step?.kind === "tool" && typeof step.tool === "string" ? step.tool : null;
};

export async function runAgent(deps: AgentDeps, input: AgentInput): Promise<AgentResult> {
  const { task, orgId } = input;
  const allowed: ToolName[] = task.allowedTools.filter((t) => connectedTools().includes(t));
  const schema = buildStepSchema(allowed, task.finalSchema);
  const llm = meteredLlm(deps, { orgId, task });
  const drafts: string[] = [];
  const caps: ToolCapabilities = {
    async draftAction(kind, payload) {
      const { id } = await withOrgContext(deps.db, { orgId, role: "SYSTEM" }, (tx) => createPendingAction(tx, { orgId, kind, payload, source: `ia:${task.name}` }));
      drafts.push(id);
      return { actionId: id };
    },
    async readSellableStock(query) {
      const rows = await withOrgContext(deps.db, { orgId, role: "SYSTEM" }, (tx) => searchStockArticles(tx, query));
      return rows.flatMap((r) => (r.level ? [{ label: r.label, unit: r.unit, level: r.level }] : []));
    },
    async readFreeSlots(q) {
      return withOrgContext(deps.db, { orgId, role: "SYSTEM" }, async (tx) => {
        const territory = await orgTerritory(tx);
        const rules = await getPlanningRules(tx);
        const work = await getWorkTime(tx);
        const from = dayBounds(q.from, territory).start;
        const to = dayBounds(q.to, territory).end;
        const missions = await planningMissions(tx, addDays(q.from, -1), addDays(q.to, 1));
        const agenda = await busyBetween(tx, from, to);
        const busy = [...missions.flatMap((m) => missionBusy(m, rules, territory)), ...agenda.map((b) => ({ start: b.start, end: b.end, kind: "AGENDA" as const }))];
        const slots = freeSlots({ workDays: work.workDays, workHours: work.workHours, rules, busy, from, to, durationMinutes: q.durationMinutes, now: deps.now(), territory });
        return { territory, slots };
      });
    },
  };

  const system = [task.instructions, UNTRUSTED_RULES, input.trusted ? `Informations de l'entreprise (fournies par le dirigeant) :\n${input.trusted}` : ""].filter(Boolean).join("\n\n");
  const messages: LlmMessage[] = [{ role: "system", content: system }];
  for (const u of input.untrusted ?? []) messages.push({ role: "user", content: wrapUntrusted(u) });
  messages.push({ role: "user", content: "Réponds uniquement dans le format imposé." });

  const outcome = await boundedLoop<{ ok: true; value: unknown } | { ok: false; reason: AgentFailure }>(MAX_STEPS, async () => {
    const r = await llm.complete({ messages, schemaName: "etape", schema, maxTokens: task.maxTokens });
    if (!r.ok) return { done: { ok: false, reason: r.reason === "BUDGET" ? "BUDGET" : r.reason === "REPONSE_INVALIDE" ? "REPONSE_INVALIDE" : "INDISPONIBLE" } };
    const step = parseStep(r.json, allowed, task.finalZod);
    if (step.kind === "invalide") {
      const name = rawToolName(r.json);
      const refused = name !== null && !(allowed as string[]).includes(name);
      return { done: { ok: false, reason: refused ? "OUTIL_REFUSE" : "REPONSE_INVALIDE" } };
    }
    if (step.kind === "final") return { done: { ok: true, value: step.value } };
    if (toolLevel(step.tool) === 2 && drafts.length >= MAX_DRAFTS_PER_RUN) return { done: { ok: false, reason: "TROP_DE_BROUILLONS" } };
    const handler = toolHandlers[step.tool];
    if (!handler) return { done: { ok: false, reason: "OUTIL_REFUSE" } };
    let result: unknown;
    try {
      result = await handler(step.args, caps);
    } catch {
      return { done: { ok: false, reason: "INDISPONIBLE" } };
    }
    messages.push({ role: "assistant", content: JSON.stringify(r.json) });
    messages.push({ role: "user", content: `Résultat de l'outil ${step.tool} : ${JSON.stringify(result)}` });
    return { continue: true };
  });

  const steps = outcome.steps;
  const final = "exhausted" in outcome ? ({ ok: false, reason: "TROP_D_ETAPES" } as const) : outcome.done;
  deps.log?.("assistant", { task: task.name, steps, outcome: final.ok ? "OK" : final.reason, drafts: drafts.length });
  return final.ok ? { ok: true, value: final.value, drafts, steps } : { ok: false, reason: final.reason, drafts, steps };
}
