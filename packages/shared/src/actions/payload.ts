import type { z } from "zod";
import { actionPayloadSchemas, type ActionKind, type ActionPayloadOf } from "./schemas.js";

/** JSON aux clés triées récursivement : même contenu = même chaîne, quel que soit l'ordre des clés. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** Chaîne dont le serveur calcule l'empreinte SHA-256 (le calcul vit côté serveur, `@timbak/db`). */
export function payloadHashInput(kind: ActionKind, payload: unknown): string {
  return canonicalJson({ kind, payload });
}

export function parseActionPayload<K extends ActionKind>(kind: K, value: unknown): { ok: true; payload: ActionPayloadOf<K> } | { ok: false } {
  const schema = (actionPayloadSchemas as Record<string, z.ZodType | undefined>)[kind];
  if (!schema) return { ok: false };
  const parsed = schema.safeParse(value);
  return parsed.success ? { ok: true, payload: parsed.data as ActionPayloadOf<K> } : { ok: false };
}
