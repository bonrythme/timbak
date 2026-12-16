import { useEffect, type ReactNode } from "react";
import { Sidebar } from "./Sidebar.js";
import type { NavEntry, NavId } from "./nav.js";

export interface ShellNav {
  company: string;
  groups: { title: string; entries: NavEntry[] }[];
  footer: NavEntry[];
  active: NavId | null;
  offline: boolean;
  onNav: (id: NavId) => void;
  onPalette: () => void;
}

/**
 * Coque du dirigeant sur ordinateur large (T4.4, ADR-050) : barre latérale à gauche, écran courant à droite.
 * `Ctrl + K` / `⌘ + K` ouvre la palette (même dans un champ de saisie, sans en changer le texte).
 *
 * Sans `nav` (fenêtre étroite, salarié, connexion…), les mêmes enveloppes restent en place, en `display: contents` :
 * l'écran courant garde sa place dans l'arbre et n'est jamais remonté quand la fenêtre passe sous 1024 px ou y revient
 * (sinon une saisie en cours serait perdue).
 */
export function Shell(props: { nav: ShellNav | null; palette: ReactNode; children: ReactNode }) {
  const onPalette = props.nav?.onPalette;
  useEffect(() => {
    if (!onPalette) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        onPalette();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onPalette]);
  const nav = props.nav;
  return (
    <div className={nav ? "flex min-h-screen bg-app" : "contents"} data-shell={nav ? "on" : "off"}>
      {nav ? <Sidebar company={nav.company} groups={nav.groups} footer={nav.footer} active={nav.active} offline={nav.offline} onNav={nav.onNav} onSearch={nav.onPalette} /> : null}
      <div className={nav ? "min-w-0 flex-1" : "contents"}>{props.children}</div>
      {nav ? props.palette : null}
    </div>
  );
}
