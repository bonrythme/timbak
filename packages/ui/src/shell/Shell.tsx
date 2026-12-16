import { useEffect, type ReactNode } from "react";
import { Sidebar } from "./Sidebar.js";
import type { NavEntry, NavId } from "./nav.js";

/**
 * Coque du dirigeant sur ordinateur large (T4.4, ADR-050) : barre latérale à gauche, écran courant à droite.
 * `Ctrl + K` / `⌘ + K` ouvre la palette (même dans un champ de saisie, sans en changer le texte).
 */
export function Shell(props: {
  company: string;
  groups: { title: string; entries: NavEntry[] }[];
  footer: NavEntry[];
  active: NavId | null;
  offline: boolean;
  onNav: (id: NavId) => void;
  onPalette: () => void;
  palette: ReactNode;
  children: ReactNode;
}) {
  const { onPalette } = props;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        onPalette();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onPalette]);
  return (
    <div className="flex min-h-screen bg-app">
      <Sidebar company={props.company} groups={props.groups} footer={props.footer} active={props.active} offline={props.offline} onNav={props.onNav} onSearch={onPalette} />
      <div className="min-w-0 flex-1">{props.children}</div>
      {props.palette}
    </div>
  );
}
