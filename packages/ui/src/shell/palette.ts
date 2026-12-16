import type { TradePack } from "@timbak/shared";
import { missionTexts } from "../screens/missions/missions-label.js";
import { navModel, type NavContext, type NavId } from "./nav.js";

/** Actions rapides de la palette (T4.4, ADR-050) : les entrées de la barre + quelques créations. */
export type CreateId = "nouveau-devis" | "dicter-devis" | "nouveau-client" | "nouvelle-mission" | "nouveau-dossier";
export type QuickActionId = NavId | CreateId;

export interface QuickAction {
  id: QuickActionId;
  label: string;
  enabled: boolean;
}

/** Créations utilisables sans réseau (brouillon de devis local, ADR-039). */
const OFFLINE_CREATE: ReadonlySet<CreateId> = new Set<CreateId>(["nouveau-devis"]);

export function quickActions(ctx: NavContext): QuickAction[] {
  const m = navModel(ctx);
  const nav = [...m.groups.flatMap((g) => g.entries), ...m.footer].map((e) => ({ id: e.id, label: e.label, enabled: e.enabled }));
  const create = (id: CreateId, label: string): QuickAction => ({ id, label, enabled: !ctx.offline || OFFLINE_CREATE.has(id) });
  return [
    create("nouveau-devis", "Nouveau devis"),
    create("dicter-devis", "Dicter un devis"),
    create("nouveau-client", "Nouveau client"),
    create("nouvelle-mission", missionTexts(ctx.pack as TradePack | null).create),
    create("nouveau-dossier", "Nouveau dossier administratif"),
    ...nav,
  ];
}

/** Sans accents, sans majuscules. */
export const fold = (s: string): string => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/**
 * Filtre au clavier : chaque mot tapé doit se trouver dans le libellé ; les libellés dont un mot commence par la
 * saisie viennent d'abord. Vide : tout, dans l'ordre. Les actions indisponibles (hors ligne) sont retirées.
 */
export function filterActions(list: QuickAction[], q: string): QuickAction[] {
  const usable = list.filter((a) => a.enabled);
  const words = fold(q).split(/\s+/).filter(Boolean);
  if (words.length === 0) return usable;
  const hits = usable.filter((a) => words.every((w) => fold(a.label).includes(w)));
  const starts = (a: QuickAction) => fold(a.label).split(/[\s'’]+/).some((part) => part.startsWith(words[0]!));
  return [...hits.filter(starts), ...hits.filter((a) => !starts(a))];
}

