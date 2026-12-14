export type BankTab = "importer" | "pointer" | "disponible";

const TABS: { tab: BankTab; label: string }[] = [
  { tab: "importer", label: "Importer" },
  { tab: "pointer", label: "À pointer" },
  { tab: "disponible", label: "Mon disponible" },
];

/** Les 3 écrans de « Ma banque » (T2.4 étape 2) : liens simples, l'écran ouvert est souligné. */
export function BankNav(props: { current: BankTab; onTab: (t: BankTab) => void }) {
  return (
    <nav aria-label="Ma banque" className="flex gap-2">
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
