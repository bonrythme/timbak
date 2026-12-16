import { parseSearchQuery, type SearchGroup, type SearchItem, type SearchResultDto, type TradePack } from "@timbak/shared";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ApiClient } from "../api/client.js";
import { Icon } from "../components/icons.js";
import { CLIENTS_TEXT, noResultText, searchGroupTitle, searchItemText } from "../screens/clients/clients-text.js";
import { filterActions, type QuickAction, type QuickActionId } from "./palette.js";

export const PALETTE_TEXT = {
  title: "Rechercher ou aller à",
  placeholder: "Un écran, un client, un numéro, un montant…",
  actions: "Aller à",
  offline: "La recherche demande du réseau.",
  failed: "Recherche impossible pour l'instant.",
  searching: "Recherche…",
  seeAll: "Voir tous les résultats",
} as const;

/** Résultats montrés par groupe dans la palette (l'écran Recherche montre tout). */
const PER_GROUP = 5;

type Option =
  | { kind: "action"; key: string; action: QuickAction }
  | { kind: "result"; key: string; group: SearchGroup; item: SearchItem }
  | { kind: "all"; key: string };

/**
 * Palette `Ctrl + K` / `⌘ + K` (T4.4, ADR-050) : actions rapides filtrées au clavier, puis recherche (GET /search,
 * ADR-043) 300 ms après la dernière frappe, à partir de 2 caractères. Fermée par Échap ou un clic à côté ; le focus
 * revient là où il était (un texte en cours de saisie n'est jamais touché).
 */
export function CommandPalette(props: {
  api: ApiClient;
  pack: TradePack | null;
  actions: QuickAction[];
  offline: boolean;
  onClose: () => void;
  onAction: (id: QuickActionId) => void;
  onOpenResult: (q: string, group: SearchGroup, item: SearchItem) => void;
  onSeeAll: (q: string) => void;
}) {
  const [q, setQ] = useState("");
  const [result, setResult] = useState<{ q: string; data: SearchResultDto } | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "error">("idle");
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const before = useRef<Element | null>(null);
  const dialog = useRef<HTMLDivElement>(null);

  useEffect(() => {
    before.current = document.activeElement;
    input.current?.focus();
    return () => {
      const el = before.current;
      if (el instanceof HTMLElement && el.isConnected) el.focus();
    };
  }, []);

  const searchable = !props.offline && parseSearchQuery(q) !== null;
  useEffect(() => {
    setResult(null);
    if (!searchable) return setState("idle");
    setState("loading");
    const ctl = new AbortController();
    const timer = setTimeout(() => {
      props.api.search(q, ctl.signal).then(
        (data) => {
          if (ctl.signal.aborted) return;
          setResult({ q, data });
          setState("idle");
        },
        () => !ctl.signal.aborted && setState("error"),
      );
    }, 300);
    return () => {
      clearTimeout(timer);
      ctl.abort();
    };
  }, [q, searchable, props.api]);

  const options = useMemo<Option[]>(() => {
    const out: Option[] = filterActions(props.actions, q).map((a) => ({ kind: "action", key: `a:${a.id}`, action: a }));
    if (result) {
      for (const g of result.data.groups) for (const i of g.items.slice(0, PER_GROUP)) out.push({ kind: "result", key: `r:${g.key}:${i.id}`, group: g.key, item: i });
      if (result.data.groups.length > 0) out.push({ kind: "all", key: "all" });
    }
    return out;
  }, [props.actions, q, result]);
  // Les actions changent (réseau perdu ou revenu, palette ouverte) : la sélection repart de la première.
  const actionsKey = props.actions.map((a) => a.id).join(",");
  useEffect(() => setActive(0), [q, result, actionsKey]);
  // L'option choisie au clavier reste visible dans la liste qui défile.
  useEffect(() => {
    const o = options[active];
    if (o) document.getElementById(id(o))?.scrollIntoView({ block: "nearest" });
  }, [active, options]);
  // Échap ferme la palette même si le focus est ailleurs ; le focus ne sort pas de la fenêtre (un seul champ).
  const { onClose } = props;
  useEffect(() => {
    const onWindowKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    const keepFocus = (e: FocusEvent) => {
      if (e.target instanceof Node && !dialog.current?.contains(e.target)) input.current?.focus();
    };
    window.addEventListener("keydown", onWindowKey);
    document.addEventListener("focusin", keepFocus);
    return () => {
      window.removeEventListener("keydown", onWindowKey);
      document.removeEventListener("focusin", keepFocus);
    };
  }, [onClose]);

  function choose(o: Option | undefined) {
    if (!o) return;
    props.onClose();
    if (o.kind === "action") props.onAction(o.action.id);
    else if (o.kind === "result") props.onOpenResult(result?.q ?? q, o.group, o.item);
    else props.onSeeAll(result?.q ?? q);
  }

  function onKey(e: React.KeyboardEvent) {
    if (e.key === "Tab") {
      // Un seul champ dans la fenêtre : Tab et Maj+Tab restent dessus.
      e.preventDefault();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => Math.min(i + 1, options.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      choose(options[active]);
    }
  }

  const id = (o: Option) => `palette-${o.key.replace(/[^\w-]/g, "-")}`;
  const actions = options.filter((o) => o.kind === "action");
  const results = options.filter((o) => o.kind !== "action");
  const row = (o: Option, content: React.ReactNode) => {
    const i = options.indexOf(o);
    return (
      <li
        key={o.key}
        id={id(o)}
        role="option"
        aria-selected={i === active}
        onMouseMove={() => setActive(i)}
        onClick={() => choose(o)}
        className={`flex min-h-12 cursor-pointer items-center gap-3 rounded-[var(--radius-sm)] px-3 text-base ${i === active ? "bg-hover text-primary" : "text-text-body"}`}
      >
        {content}
      </li>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/55 px-4 pt-[12vh]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) props.onClose();
      }}
    >
      <div ref={dialog} role="dialog" aria-modal="true" aria-label={PALETTE_TEXT.title} onKeyDown={onKey} className="flex max-h-[70vh] w-full max-w-[640px] flex-col overflow-hidden rounded-[var(--radius-lg)] border border-line bg-elevated shadow-[0_16px_40px_rgba(0,0,0,0.45)]">
        <div className="flex items-center gap-3 border-b border-line-subtle px-4">
          <Icon name="recherche" className="text-secondary" />
          <input
            ref={input}
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-liste"
            aria-activedescendant={options[active] ? id(options[active]) : undefined}
            aria-label={PALETTE_TEXT.title}
            placeholder={PALETTE_TEXT.placeholder}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            className="min-h-14 flex-1 bg-transparent text-base text-primary outline-none placeholder:text-muted"
          />
        </div>
        <ul id="palette-liste" role="listbox" aria-label={PALETTE_TEXT.title} className="flex flex-col gap-0.5 overflow-y-auto p-2">
          {actions.length > 0 && (
            <li role="presentation" className="px-3 pt-1 pb-1 text-base text-muted">
              {PALETTE_TEXT.actions}
            </li>
          )}
          {actions.map((o) => row(o, <span className="truncate">{o.kind === "action" ? o.action.label : ""}</span>))}
          {result?.data.groups.map((g) => {
            const items = results.filter((o) => o.kind === "result" && o.group === g.key);
            return [
              <li key={`t:${g.key}`} role="presentation" className="px-3 pt-3 pb-1 text-base text-muted">
                {searchGroupTitle(g.key, props.pack)}
              </li>,
              ...items.map((o) => {
                const t = o.kind === "result" ? searchItemText(o.group, o.item) : { title: "", detail: null };
                return row(
                  o,
                  <span className="flex min-w-0 flex-1 items-baseline justify-between gap-3 py-2">
                    <span className="truncate">{t.title}</span>
                    {t.detail && <span className="amount shrink-0 text-secondary">{t.detail}</span>}
                  </span>,
                );
              }),
            ];
          })}
          {results
            .filter((o) => o.kind === "all")
            .map((o) => row(o, <span className="text-accent">{PALETTE_TEXT.seeAll}</span>))}
        </ul>
        <div className="border-t border-line-subtle px-4 py-3 empty:hidden" role="status">
          {props.offline && q.trim() !== "" ? <p className="text-base text-secondary">{PALETTE_TEXT.offline}</p> : null}
          {!props.offline && state === "error" ? <p className="text-base text-secondary">{PALETTE_TEXT.failed}</p> : null}
          {!props.offline && state === "loading" ? <p className="text-base text-secondary">{PALETTE_TEXT.searching}</p> : null}
          {!props.offline && state === "idle" && result && result.data.groups.length === 0 && actions.length === 0 ? <p className="text-base text-secondary">{noResultText(result.q)}</p> : null}
          {!props.offline && q.trim() !== "" && !searchable && actions.length === 0 ? <p className="text-base text-secondary">{CLIENTS_TEXT.searchHint}</p> : null}
        </div>
      </div>
    </div>
  );
}
