import { Logo } from "../components/brand.js";
import { Icon } from "../components/icons.js";
import type { NavEntry, NavId } from "./nav.js";

/** Raccourci affiché selon l'ordinateur : ⌘K sur Mac, Ctrl K ailleurs. */
export function shortcutLabel(): string {
  const platform = typeof navigator !== "undefined" ? navigator.platform || navigator.userAgent : "";
  return /Mac|iPhone|iPad/.test(platform) ? "⌘K" : "Ctrl K";
}

function Entry({ entry, active, onNav }: { entry: NavEntry; active: boolean; onNav: (id: NavId) => void }) {
  return (
    <li>
      <button
        type="button"
        disabled={!entry.enabled}
        aria-current={active ? "page" : undefined}
        onClick={() => onNav(entry.id)}
        className={`relative flex min-h-12 w-full items-center gap-3 rounded-[var(--radius-sm)] px-3 text-left text-base transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50 ${
          active ? "bg-elevated text-primary before:absolute before:inset-y-2 before:left-0 before:w-0.5 before:rounded-full before:bg-accent" : "text-text-body hover:bg-hover hover:text-primary"
        }`}
      >
        <Icon name={entry.icon} />
        <span className="truncate">{entry.label}</span>
      </button>
    </li>
  );
}

/**
 * Barre latérale du dirigeant sur ordinateur (T4.4, ADR-050) : logo, entreprise, « Rechercher… », 3 groupes, pied.
 * Aucune pastille ni chiffre. La liste défile si la fenêtre est basse ; en-tête et pied restent visibles.
 */
export function Sidebar(props: {
  company: string;
  groups: { title: string; entries: NavEntry[] }[];
  footer: NavEntry[];
  active: NavId | null;
  offline: boolean;
  onNav: (id: NavId) => void;
  onSearch: () => void;
}) {
  return (
    <aside className="sticky top-0 flex h-screen w-[var(--sidebar-width)] shrink-0 flex-col border-r border-line-subtle bg-sidebar">
      <div className="flex flex-col gap-3 px-4 pt-5 pb-3">
        <Logo height={22} className="self-start" />
        <p className="truncate text-base text-secondary" title={props.company}>
          {props.company}
        </p>
        <button
          type="button"
          onClick={props.onSearch}
          aria-keyshortcuts="Control+K Meta+K"
          aria-label={`Aller à un écran ou chercher (${shortcutLabel()})`}
          className="flex min-h-12 w-full items-center gap-3 rounded-[var(--radius-md)] border border-line bg-input px-3 text-left text-base text-secondary transition-colors duration-150 hover:border-line-hover"
        >
          <Icon name="recherche" />
          <span className="flex-1">Rechercher…</span>
          <kbd className="font-sans text-base text-muted">{shortcutLabel()}</kbd>
        </button>
      </div>
      <nav aria-label="Navigation principale" className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-2 py-2">
        {props.groups.map((g) => (
          <section key={g.title} aria-label={g.title} className="flex flex-col gap-1">
            <p className="px-3 pt-1 text-base text-muted">{g.title}</p>
            <ul className="flex flex-col gap-0.5">
              {g.entries.map((e) => (
                <Entry key={e.id} entry={e} active={props.active === e.id} onNav={props.onNav} />
              ))}
            </ul>
          </section>
        ))}
        {props.offline && <p className="px-3 text-base text-secondary">Il faut du réseau pour les autres écrans.</p>}
      </nav>
      <ul aria-label="Compte" className="flex flex-col gap-0.5 border-t border-line-subtle px-2 py-2">
        {props.footer.map((e) => (
          <Entry key={e.id} entry={e} active={props.active === e.id} onNav={props.onNav} />
        ))}
      </ul>
    </aside>
  );
}
