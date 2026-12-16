import { normalizeName } from "@timbak/shared";

/**
 * Développement et tests de bout en bout uniquement (`MISTRAL_MODE=fake`) : imite la lecture d'une demande de client
 * (T4.1 étape 2) sans aucun appel extérieur. Repère les articles du catalogue cités avec le nombre qui les précède,
 * un email et un téléphone ; rien de reconnu, « sur mesure » ou un point d'interrogation → demande à préciser.
 */
const CATALOG_LINE = /^([0-9a-f-]{36}) \| (.+) \| ([A-Z0-9_]+)$/gm;

export function fakeRequestReading(system: string, text: string) {
  const norm = normalizeName(text);
  const lines: { itemId: string | null; label: string; qty: string | null }[] = [];
  for (const m of system.matchAll(CATALOG_LINE)) {
    const label = normalizeName(m[2]!);
    const at = norm.indexOf(label);
    if (at < 0) continue;
    const qty = /(?:^|\s)(\d+(?:[.,]\d{1,3})?)\s+(?:\S+\s+){0,2}$/.exec(norm.slice(0, at))?.[1] ?? null;
    lines.push({ itemId: m[1]!, label: m[2]!, qty });
  }
  const vague = /sur mesure|\?/.test(norm) || lines.length === 0;
  if (lines.length === 0 && text) lines.push({ itemId: null, label: text.slice(0, 120), qty: null });
  const email = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/.exec(text)?.[0]?.toLowerCase() ?? null;
  const phone = /(?:\+33\s?|0)[1-9](?:[\s.]?\d{2}){4}/.exec(text)?.[0] ?? null;
  const wished = /semaine/.test(norm) ? { kind: "SEMAINE", date: null } : /mois/.test(norm) ? { kind: "MOIS", date: null } : { kind: "ASAP", date: null };
  return {
    lines,
    wished,
    clear: !vague,
    question: vague ? "Pouvez-vous préciser les dimensions et le lieu ?" : null,
    contact: { name: null, email, phone, address: null },
  };
}
