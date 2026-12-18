import { useEffect, useRef, type ReactNode } from "react";
import { useLayout } from "../shell/layout.js";
import { BottomActions } from "../screens/onboarding/common.js";
import { BrandHeader, screenClass } from "./ui.js";

const present = (n: ReactNode) => n !== undefined && n !== null && n !== false;

/** Confirmation ou message d'une action : amené à l'écran à son ouverture (jamais ouvert hors de vue). */
function Notice(props: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.scrollIntoView?.({ block: "nearest" });
  }, []);
  return (
    <div ref={ref} data-page-notice className="flex flex-col gap-3">
      {props.children}
    </div>
  );
}

/**
 * Fiche ou liste (T4.4, ADR-050).
 *
 * - Ordinateur large (coque) : en-tête collé en haut (titre à gauche, **un seul** bouton principal en haut à droite),
 *   puis le contenu à gauche et l'inspecteur (`aside`, 340 px) à droite, collé sous l'en-tête au défilement (il défile
 *   lui-même s'il est plus haut que la fenêtre). Les confirmations (`notice`) s'ouvrent en tête du contenu, sous le
 *   bouton de l'en-tête ; les autres boutons (`actions`) restent sous le contenu.
 * - Fenêtre étroite et téléphone : une colonne ; l'inspecteur sous le contenu ; les confirmations juste au-dessus des
 *   boutons ; le bouton principal en bas, au-dessus des autres (règle Mobile).
 *
 * Le contenu (`children`) garde la même place dans l'arbre dans les deux cas (conteneurs en `display: contents` en
 * une colonne) : passer la barre des 1024 px ne remonte pas l'écran (saisie, focus, lecture d'un vocal gardés).
 * Aucun bouton ni texte n'est ajouté : l'écran fournit les siens, seule leur place change.
 */
export function Page(props: { title: string; primary?: ReactNode; aside?: ReactNode; actions?: ReactNode; notice?: ReactNode; wide?: boolean; children: ReactNode }) {
  const layout = useLayout();
  const shell = layout === "shell";
  const hasPrimary = present(props.primary);
  const hasActions = present(props.actions);
  const hasNotice = present(props.notice);
  const hasAside = present(props.aside);
  return (
    <main className={shell ? "flex w-full flex-col" : screenClass(layout, props.wide)}>
      {shell ? (
        <header data-page-header className="sticky top-0 z-10 border-b border-line-subtle bg-app">
          <div className="flex min-h-[var(--header-height)] mx-auto w-full max-w-[1080px] items-center justify-between gap-6 px-10 py-2">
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
      ) : (
        <BrandHeader layout={layout} />
      )}
      {!shell && <h1 className="text-3xl font-semibold text-text-primary">{props.title}</h1>}
      <div className={shell ? `mx-auto grid w-full max-w-[1080px] items-start gap-6 px-10 py-8 ${hasAside ? "grid-cols-[minmax(0,1fr)_340px]" : ""}` : "contents"}>
        <div data-page-main className={shell ? "flex min-w-0 flex-col gap-6" : "contents"}>
          {shell && hasNotice ? <Notice>{props.notice}</Notice> : null}
          {props.children}
          {shell && hasActions ? <div data-actions className="flex flex-col gap-2">{props.actions}</div> : null}
        </div>
        {hasAside && (
          <div
            data-page-aside
            className={
              shell
                ? "sticky top-[calc(var(--header-height)+2rem)] flex max-h-[calc(100vh-var(--header-height)-4rem)] min-w-0 flex-col gap-4 overflow-y-auto"
                : "flex flex-col gap-4"
            }
          >
            {props.aside}
          </div>
        )}
      </div>
      {!shell && hasNotice && <Notice>{props.notice}</Notice>}
      {!shell && (hasPrimary || hasActions) && (
        <BottomActions>
          {props.primary}
          {props.actions}
        </BottomActions>
      )}
    </main>
  );
}
