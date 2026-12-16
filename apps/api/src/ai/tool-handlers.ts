import { formatQuantity, localDate, localMinutes, sellable, stockStatus, toolArgsSchemas, type ActionKind, type StockLevel, type StockUnit, type Territory, type ToolName } from "@timbak/shared";

/**
 * Exécution des outils branchés (T1.3, ADR-023). Un outil ne reçoit **qu'une** capacité, jamais la base ni un
 * fournisseur : un outil de niveau 2 ne peut que créer une action « à valider » (T1.2). Ce fichier n'importe
 * ni `@timbak/db` ni `providers/` (vérifié par boundaries.test.ts).
 */
export interface ToolCapabilities {
  draftAction(kind: ActionKind, payload: unknown): Promise<{ actionId: string }>;
  /** Articles comptés en stock, non retirés, dont le nom contient `query` (10 au plus). Lecture seule. */
  readSellableStock(query: string): Promise<{ label: string; unit: StockUnit; level: StockLevel }[]>;
  /** Créneaux libres (T4.1) calculés par le code du planning, avec le territoire pour l'heure locale. Lecture seule. */
  readFreeSlots(q: { from: string; to: string; durationMinutes: number }): Promise<{ territory: Territory; slots: { start: Date; end: Date }[] }>;
}

const hhmm = (at: Date, territory: Territory) => {
  const m = localMinutes(at, territory);
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};

function stateText(level: StockLevel, unit: StockUnit): string {
  const s = stockStatus(level);
  if (s.state === "A_COMMANDER") return `à commander : ${formatQuantity(s.missingMilli, unit)}`;
  return { DISPONIBLE: "disponible", EPUISE: "épuisé", A_VERIFIER: "stock à vérifier" }[s.state];
}
export type ToolHandler = (args: unknown, caps: ToolCapabilities) => Promise<unknown>;

export const toolHandlers: Readonly<Partial<Record<ToolName, ToolHandler>>> = Object.freeze({
  get_available_slots: async (args, caps) => {
    const q = toolArgsSchemas.get_available_slots.parse(args);
    const { territory, slots } = await caps.readFreeSlots(q);
    // Heure locale seulement : l'assistant n'a rien à convertir ni à calculer.
    return { creneaux: slots.map((s) => ({ date: localDate(s.start, territory), debut: hhmm(s.start, territory), fin: hhmm(s.end, territory) })) };
  },
  get_sellable_stock: async (args, caps) => {
    const { query } = toolArgsSchemas.get_sellable_stock.parse(args);
    const rows = await caps.readSellableStock(query);
    // Champs recopiés un par un : aucun prix ne peut passer, même si la capacité en renvoyait.
    return { articles: rows.map((r) => ({ nom: r.label, disponible: formatQuantity(sellable(r.level), r.unit), etat: stateText(r.level, r.unit) })) };
  },
  create_draft_email: async (args, caps) => {
    const { actionId } = await caps.draftAction("EMAIL", args);
    return { brouillon: "créé, en attente de validation par le dirigeant", actionId };
  },
});
