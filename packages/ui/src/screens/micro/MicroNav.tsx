export type MicroTab = "recettes" | "declarer" | "seuils";

const TABS: { tab: MicroTab; label: string }[] = [
  { tab: "recettes", label: "Mes recettes" },
  { tab: "declarer", label: "À déclarer" },
  { tab: "seuils", label: "Mes seuils" },
];

/** Les 3 écrans de « Mes chiffres » (T2.4) : liens simples, l'écran ouvert est souligné. */
export function MicroNav(props: { current: MicroTab; onTab: (t: MicroTab) => void }) {
  return (
    <nav aria-label="Mes chiffres" className="flex gap-2">
      {TABS.map((t) => (
        <button
          key={t.tab}
          type="button"
          aria-current={t.tab === props.current ? "page" : undefined}
          onClick={() => props.onTab(t.tab)}
          className={`min-h-12 flex-1 rounded-full px-2 text-base ${t.tab === props.current ? "bg-chrome-hover font-semibold text-text-primary" : "text-accent-primary hover:bg-chrome-hover"}`}
        >
          {t.label}
        </button>
      ))}
    </nav>
  );
}
