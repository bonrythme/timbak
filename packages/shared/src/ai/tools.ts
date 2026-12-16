import { z } from "zod";
import { emailPayloadSchema } from "../actions/schemas.js";

/**
 * Registre fermé des outils de l'assistant (T1.3, CLAUDE.md §6, ADR-010, ADR-023) : la matrice d'autonomie, telle quelle.
 * Niveau 1 : lecture et classement internes. Niveau 2 : écrit seulement une action « à valider » (T1.2).
 * Niveau 3 (paiements, déclarations, avoirs, suppressions, envois directs, signature du dirigeant, Mémoire) : n'existe pas ici.
 * Toute modification de cette liste demande l'accord de Nicolas (CLAUDE.md §8).
 */
export const TOOL_NAMES = [
  "get_available_slots",
  "get_sellable_stock",
  "calculate_invoice_totals",
  "classify_expense",
  "validate_admin_piece",
  "create_promise",
  "create_draft_email",
  "prepare_quote_draft",
  "prepare_supplier_order",
] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

export interface ToolEntry {
  name: ToolName;
  level: 1 | 2;
  status: "BRANCHE" | "PREVU";
  plannedIn?: string;
}

const entry = (name: ToolName, level: 1 | 2, plannedIn?: string): Readonly<ToolEntry> =>
  Object.freeze(plannedIn ? { name, level, status: "PREVU" as const, plannedIn } : { name, level, status: "BRANCHE" as const });

export const AI_TOOLS: readonly Readonly<ToolEntry>[] = Object.freeze([
  entry("get_available_slots", 1),
  entry("get_sellable_stock", 1),
  entry("calculate_invoice_totals", 1, "T2.3"),
  entry("classify_expense", 1, "T2.4"),
  entry("validate_admin_piece", 1, "T3.3"),
  entry("create_promise", 1, "T4.2"),
  entry("create_draft_email", 2),
  entry("prepare_quote_draft", 2, "T2.2"),
  entry("prepare_supplier_order", 2, "T3.2"),
]);

/** Arguments des outils branchés, validés par le serveur avant toute exécution. */
const realDate = z.iso.date();
const DAY_MS = 86_400_000;

export const toolArgsSchemas = {
  /** Lecture seule (T4.1, ADR-044) : créneaux libres calculés par le code, 31 jours au plus. */
  get_available_slots: z
    .object({ from: realDate, to: realDate, durationMinutes: z.number().int().min(15).max(1440) })
    .strict()
    .refine((a) => a.from <= a.to && Date.parse(`${a.to}T00:00:00Z`) - Date.parse(`${a.from}T00:00:00Z`) <= 31 * DAY_MS, "31 jours au plus"),
  /** Lecture seule (T2.1, ADR-025) : articles dont le nom contient la recherche. Jamais de prix en sortie. */
  get_sellable_stock: z.object({ query: z.string().trim().min(1).max(80) }).strict(),
  create_draft_email: emailPayloadSchema,
} as const satisfies Partial<Record<ToolName, z.ZodType>>;

/** Garde-fou des tests : aucun nom d'outil ne peut ressembler à une action de niveau 3. */
export const FORBIDDEN_TOOL_PATTERNS: readonly RegExp[] = Object.freeze([
  /pay|paie|virement|transfer/i,
  /urssaf|declar/i,
  /credit|avoir/i,
  /delet|supprim|remove|purge|erase/i,
  /send|envoi|transmit|publish/i,
  /sign|stamp|tampon/i,
  /memor|memoire/i,
  /approv|valider_action|execut/i,
]);

export function connectedTools(): ToolName[] {
  return AI_TOOLS.filter((t) => t.status === "BRANCHE").map((t) => t.name);
}
const isConnected = (name: string): name is keyof typeof toolArgsSchemas =>
  AI_TOOLS.some((t) => t.name === name && t.status === "BRANCHE") && Object.hasOwn(toolArgsSchemas, name);

/**
 * Schéma JSON d'une étape (sortie structurée imposée, choix de Nicolas) : soit un outil de la liste fermée `allowed`,
 * soit la réponse finale. L'assistant ne peut pas nommer un autre outil.
 */
export function buildStepSchema(allowed: readonly ToolName[], finalSchema: object): object {
  const variants: object[] = allowed.map((name) => {
    if (!isConnected(name)) throw new Error(`Outil non branché : ${name}`);
    const args = z.toJSONSchema(toolArgsSchemas[name], { io: "input" }) as Record<string, unknown>;
    delete args["$schema"];
    return {
      type: "object",
      additionalProperties: false,
      required: ["kind", "tool", "args"],
      properties: { kind: { type: "string", enum: ["tool"] }, tool: { type: "string", enum: [name] }, args },
    };
  });
  const final = { ...(finalSchema as Record<string, unknown>) };
  delete final["$schema"];
  variants.push({
    type: "object",
    additionalProperties: false,
    required: ["kind", "final"],
    properties: { kind: { type: "string", enum: ["final"] }, final },
  });
  return { type: "object", additionalProperties: false, required: ["step"], properties: { step: { anyOf: variants } } };
}

export type ParsedStep = { kind: "tool"; tool: ToolName; args: unknown } | { kind: "final"; value: unknown } | { kind: "invalide" };

const envelope = z.object({ step: z.object({ kind: z.enum(["tool", "final"]) }).passthrough() }).strict();

/** Revalide la réponse (on ne fait pas confiance au mode « strict » du fournisseur). */
export function parseStep(raw: unknown, allowed: readonly ToolName[], finalZod: z.ZodType): ParsedStep {
  const env = envelope.safeParse(raw);
  if (!env.success) return { kind: "invalide" };
  const step = env.data.step as Record<string, unknown>;
  if (step["kind"] === "final") {
    if (Object.keys(step).some((k) => k !== "kind" && k !== "final")) return { kind: "invalide" };
    const f = finalZod.safeParse(step["final"]);
    return f.success ? { kind: "final", value: f.data } : { kind: "invalide" };
  }
  if (Object.keys(step).some((k) => k !== "kind" && k !== "tool" && k !== "args")) return { kind: "invalide" };
  const tool = step["tool"];
  if (typeof tool !== "string" || !(allowed as readonly string[]).includes(tool) || !isConnected(tool)) return { kind: "invalide" };
  const args = toolArgsSchemas[tool].safeParse(step["args"]);
  return args.success ? { kind: "tool", tool, args: args.data } : { kind: "invalide" };
}

/** Garde-fous d'exécution (CLAUDE.md §6) : au plus 4 étapes et 1 brouillon « à valider » par exécution. */
export const MAX_STEPS = 4;
export const MAX_DRAFTS_PER_RUN = 1;

export function toolLevel(name: ToolName): 1 | 2 {
  return AI_TOOLS.find((t) => t.name === name)!.level;
}
