import type { ReactNode } from "react";
import { useLayout } from "../shell/layout.js";
import { BottomActions } from "../screens/onboarding/common.js";
import { BrandHeader, screenClass } from "./ui.js";

/**
 * Fiche ou liste (T4.4, ADR-050).
 *
 * - Ordinateur large (coque) : en-tête collé en haut (titre à gauche, **un seul** bouton principal en haut à droite),
 *   puis le contenu à gauche et l'inspecteur (`aside`, 340 px) à droite, collé sous l'en-tête au défilement. Les autres
 *   boutons (`actions`) restent sous le contenu.
 * - Fenêtre étroite et téléphone : une colonne ; l'inspecteur sous le contenu ; le bouton principal en bas, au-dessus
 *   des autres (règle Mobile).
 *
 * Aucun bouton ni texte n'est ajouté : l'écran fournit les siens, seule leur place change.
 */
export function Page(props: { title: string; primary?: ReactNode; aside?: ReactNode; actions?: ReactNode; wide?: boolean; children: ReactNode }) {
  const layout = useLayout();
  const hasPrimary = props.primary !== undefined && props.primary !== null && props.primary !== false;
  const hasActions = props.actions !== undefined && props.actions !== null && props.actions !== false;
  if (layout === "shell")
    return (
      <main className="flex w-full flex-col">
        <header data-page-header className="sticky top-0 z-10 border-b border-line-subtle bg-app">
          <div className="flex min-h-[var(--header-height)] w-full max-w-[1200px] items-center justify-between gap-6 px-10 py-2">
            <h1 className="min-w-0 truncate text-[28px] leading-tight font-semibold text-text-primary" title={props.title}>
              {props.title}
            </h1>
            {hasPrimary && (
              <div data-page-primary className="flex shrink-0 items-center [&_button]:!w-auto">
                {props.primary}
              </div>
            )}
          </div>
        </header>
        <div className={`grid w-full max-w-[1200px] items-start gap-6 px-10 py-8 ${props.aside ? "grid-cols-[minmax(0,1fr)_340px]" : ""}`}>
          <div data-page-main className="flex min-w-0 flex-col gap-6">
            {props.children}
            {hasActions && <div className="flex max-w-md flex-col gap-2">{props.actions}</div>}
          </div>
          {props.aside && (
            <div data-page-aside className="sticky top-[calc(var(--header-height)+2rem)] flex min-w-0 flex-col gap-4">
              {props.aside}
            </div>
          )}
        </div>
      </main>
    );
  return (
    <main className={screenClass(layout, props.wide)}>
      <BrandHeader layout={layout} />
      <h1 className="text-3xl font-semibold text-text-primary">{props.title}</h1>
      {props.children}
      {props.aside && (
        <div data-page-aside className="flex flex-col gap-4">
          {props.aside}
        </div>
      )}
      {(hasPrimary || hasActions) && (
        <BottomActions>
          {props.primary}
          {props.actions}
        </BottomActions>
      )}
    </main>
  );
}
