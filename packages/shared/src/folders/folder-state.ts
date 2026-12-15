import type { FolderState, PieceItem, PieceStatus } from "./schemas.js";

/** État du dossier, calculé : une pièce retirée ne compte pas ; aucune pièce demandée = à compléter. */
export function folderStateOf(statuses: readonly PieceStatus[]): FolderState {
  const asked = statuses.filter((s) => s !== "RETIREE");
  if (asked.length === 0 || asked.some((s) => s === "A_DEPOSER" || s === "A_REFAIRE")) return "A_COMPLETER";
  return asked.every((s) => s === "ACCEPTEE") ? "COMPLET" : "A_VERIFIER";
}

/** Libellé comparé sans casse, accents ni espaces en trop. */
export function normalizePieceLabel(label: string): string {
  return label.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
}

/** Pièces de plusieurs listes réunies dans un seul dossier : les libellés identiques sont fusionnés (le premier gagne). */
export function mergePieceLists(lists: readonly (readonly PieceItem[])[]): PieceItem[] {
  const seen = new Set<string>();
  const out: PieceItem[] = [];
  for (const list of lists)
    for (const it of list) {
      const key = normalizePieceLabel(it.label);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(it);
    }
  return out;
}
