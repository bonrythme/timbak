import { createContext, useContext, useEffect, useState } from "react";

/**
 * Disposition de l'écran (T4.4, ADR-050) :
 * - `shell` : ordinateur large, dirigeant connecté, barre latérale à gauche ; l'écran prend la zone de droite ;
 * - `column` : téléphone ou fenêtre étroite, colonne centrée comme avant ;
 * - `entry` : connexion, inscription, code d'accès, parcours d'accueil : colonne centrée avec le logo en tête.
 */
export type Layout = "shell" | "column" | "entry";
export const LayoutContext = createContext<Layout>("column");
export const useLayout = (): Layout => useContext(LayoutContext);

/** Largeur à partir de laquelle la barre latérale apparaît. */
export const WIDE_MIN_PX = 1024;

/** Ce qu'il faut d'une `MediaQueryList` (testable sans navigateur). */
export interface WideQuery {
  matches: boolean;
  addEventListener(type: "change", cb: (e: { matches: boolean }) => void): void;
  removeEventListener(type: "change", cb: (e: { matches: boolean }) => void): void;
}

/** Appelle `cb` tout de suite puis à chaque changement ; renvoie de quoi arrêter de suivre. */
export function watchWide(mql: WideQuery, cb: (wide: boolean) => void): () => void {
  const on = (e: { matches: boolean }) => cb(e.matches);
  cb(mql.matches);
  mql.addEventListener("change", on);
  return () => mql.removeEventListener("change", on);
}

/** Vrai quand la fenêtre fait au moins 1024 px de large (suivi au redimensionnement). */
export function useWide(): boolean {
  const query = () => (typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia(`(min-width: ${WIDE_MIN_PX}px)`) : null);
  const [wide, setWide] = useState(() => query()?.matches ?? false);
  useEffect(() => {
    const mql = query();
    return mql ? watchWide(mql, setWide) : undefined;
  }, []);
  return wide;
}
