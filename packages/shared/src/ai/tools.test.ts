import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { AI_TOOLS, buildStepSchema, connectedTools, FORBIDDEN_TOOL_PATTERNS, parseStep, TOOL_NAMES, type ToolName } from "./tools.js";

const claudeMd = readFileSync(fileURLToPath(new URL("../../../../CLAUDE.md", import.meta.url)), "utf8");
function namesOnLine(prefix: string, stopAt?: string): string[] {
  const line = claudeMd.split("\n").find((l) => l.includes(prefix));
  if (!line) throw new Error(`Ligne introuvable dans CLAUDE.md : ${prefix}`);
  const part = stopAt ? line.slice(0, line.indexOf(stopAt)) : line;
  return [...part.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)].map((m) => m[1]!);
}
const finalZod = z.object({ resume: z.string() }).strict();
const finalSchema = z.toJSONSchema(finalZod);
const email = { to: "client@exemple.fr", subject: "Devis", text: "Bonjour" };

describe("registre des outils (CLAUDE.md §6)", () => {
  it("matrice identique à CLAUDE.md", () => {
    const n1 = namesOnLine("**Niveau 1");
    const n2 = namesOnLine("**Niveau 2", " écrit");
    expect(n1).toHaveLength(6);
    expect(n2).toHaveLength(3);
    expect(AI_TOOLS.filter((t) => t.level === 1).map((t) => t.name).sort()).toEqual([...n1].sort());
    expect(AI_TOOLS.filter((t) => t.level === 2).map((t) => t.name).sort()).toEqual([...n2].sort());
    expect(TOOL_NAMES).toHaveLength(9);
  });

  it("aucun nom de niveau 3 (payer, déclarer, avoir, supprimer, envoyer, signer, Mémoire…)", () => {
    for (const name of TOOL_NAMES) {
      const hits = FORBIDDEN_TOOL_PATTERNS.filter((re) => re.test(name));
      expect({ name, hits }).toEqual({ name, hits: [] });
    }
    // Le garde-fou attrape bien les noms interdits.
    for (const bad of ["pay_invoice", "declare_urssaf", "create_credit_note", "delete_client", "send_email", "apply_leader_signature", "update_company_memory", "approve_action"]) {
      expect(FORBIDDEN_TOOL_PATTERNS.some((re) => re.test(bad))).toBe(true);
    }
  });

  it("registre gelé", () => {
    expect(Object.isFrozen(AI_TOOLS)).toBe(true);
    for (const t of AI_TOOLS) expect(Object.isFrozen(t)).toBe(true);
  });

  it("branchés : get_available_slots (T4.1), get_sellable_stock (T2.1) et create_draft_email ; les autres indiquent leur tranche", () => {
    expect(connectedTools()).toEqual(["get_available_slots", "get_sellable_stock", "create_draft_email"]);
    for (const t of AI_TOOLS.filter((x) => x.status === "PREVU")) expect(t.plannedIn).toMatch(/^T\d\.\d$/);
  });
});

describe("schéma d'étape envoyé à l'assistant", () => {
  it("n'énumère que la liste donnée", () => {
    const json = JSON.stringify(buildStepSchema(["create_draft_email"], finalSchema));
    for (const name of TOOL_NAMES.filter((n) => n !== "create_draft_email")) expect(json).not.toContain(name);
    expect(json).toContain("create_draft_email");
    expect(JSON.stringify(buildStepSchema([], finalSchema))).not.toMatch(/create_draft_email/);
  });

  it("refuse de construire un schéma avec un outil non branché", () => {
    expect(() => buildStepSchema(["create_promise"], finalSchema)).toThrow();
  });
});

describe("get_sellable_stock", () => {
  it("arguments : une recherche de 1 à 80 caractères, rien d'autre", () => {
    const allowed: ToolName[] = ["get_sellable_stock"];
    expect(parseStep({ step: { kind: "tool", tool: "get_sellable_stock", args: { query: "colle" } } }, allowed, finalZod)).toEqual({ kind: "tool", tool: "get_sellable_stock", args: { query: "colle" } });
    expect(parseStep({ step: { kind: "tool", tool: "get_sellable_stock", args: {} } }, allowed, finalZod).kind).toBe("invalide");
    expect(parseStep({ step: { kind: "tool", tool: "get_sellable_stock", args: { query: "x".repeat(81) } } }, allowed, finalZod).kind).toBe("invalide");
    expect(parseStep({ step: { kind: "tool", tool: "get_sellable_stock", args: { query: "colle", prix: true } } }, allowed, finalZod).kind).toBe("invalide");
  });
});

describe("get_available_slots (T4.1)", () => {
  it("arguments : deux dates (31 jours au plus) et une durée de 15 min à 24 h, rien d'autre", () => {
    const allowed: ToolName[] = ["get_available_slots"];
    const ok = { from: "2026-12-15", to: "2026-12-31", durationMinutes: 90 };
    expect(parseStep({ step: { kind: "tool", tool: "get_available_slots", args: ok } }, allowed, finalZod)).toEqual({ kind: "tool", tool: "get_available_slots", args: ok });
    for (const bad of [{}, { ...ok, to: "2026-12-14" }, { ...ok, to: "2027-01-16" }, { ...ok, durationMinutes: 10 }, { ...ok, durationMinutes: 1441 }, { ...ok, from: "15/12/2026" }, { ...ok, from: "2026-02-30", to: "2026-03-01" }, { ...ok, client: "x" }]) {
      expect(parseStep({ step: { kind: "tool", tool: "get_available_slots", args: bad } }, allowed, finalZod).kind).toBe("invalide");
    }
  });
});

describe("lecture d'une étape", () => {
  const allowed: ToolName[] = ["create_draft_email"];
  it("accepte un appel d'outil valide et une réponse finale", () => {
    expect(parseStep({ step: { kind: "tool", tool: "create_draft_email", args: email } }, allowed, finalZod)).toEqual({ kind: "tool", tool: "create_draft_email", args: email });
    expect(parseStep({ step: { kind: "final", final: { resume: "ok" } } }, allowed, finalZod)).toEqual({ kind: "final", value: { resume: "ok" } });
  });
  it("refuse un outil hors liste, un outil prévu, des arguments invalides, une clé en trop", () => {
    expect(parseStep({ step: { kind: "tool", tool: "pay_invoice", args: {} } }, allowed, finalZod).kind).toBe("invalide");
    expect(parseStep({ step: { kind: "tool", tool: "create_promise", args: {} } }, ["create_promise" as ToolName], finalZod).kind).toBe("invalide");
    expect(parseStep({ step: { kind: "tool", tool: "create_draft_email", args: { ...email, to: "pas-une-adresse" } } }, allowed, finalZod).kind).toBe("invalide");
    expect(parseStep({ step: { kind: "tool", tool: "create_draft_email", args: { ...email, bcc: "x@y.fr" } } }, allowed, finalZod).kind).toBe("invalide");
    expect(parseStep({ step: { kind: "final", final: { resume: "ok", extra: 1 } } }, allowed, finalZod).kind).toBe("invalide");
    expect(parseStep({ step: { kind: "tool", tool: "create_draft_email", args: email }, autre: 1 }, allowed, finalZod).kind).toBe("invalide");
    expect(parseStep("texte", allowed, finalZod).kind).toBe("invalide");
  });
  it("un outil branché mais non autorisé pour la tâche est refusé", () => {
    expect(parseStep({ step: { kind: "tool", tool: "create_draft_email", args: email } }, [], finalZod).kind).toBe("invalide");
  });
});
