import type { ActionKind, ToolName } from "@timbak/shared";

/**
 * Exécution des outils branchés (T1.3, ADR-023). Un outil ne reçoit **qu'une** capacité, jamais la base ni un
 * fournisseur : un outil de niveau 2 ne peut que créer une action « à valider » (T1.2). Ce fichier n'importe
 * ni `@timbak/db` ni `providers/` (vérifié par boundaries.test.ts).
 */
export interface ToolCapabilities {
  draftAction(kind: ActionKind, payload: unknown): Promise<{ actionId: string }>;
}
export type ToolHandler = (args: unknown, caps: ToolCapabilities) => Promise<unknown>;

export const toolHandlers: Readonly<Partial<Record<ToolName, ToolHandler>>> = Object.freeze({
  create_draft_email: async (args, caps) => {
    const { actionId } = await caps.draftAction("EMAIL", args);
    return { brouillon: "créé, en attente de validation par le dirigeant", actionId };
  },
});
