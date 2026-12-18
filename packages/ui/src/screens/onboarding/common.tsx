import type { ReactNode } from "react";
import { BrandHeader, screenClass } from "../../components/ui.js";
import { useLayout } from "../../shell/layout.js";

/** Écran du parcours : étape n sur 6, un titre, une question, le bouton principal en bas. */
export function StepScreen(props: { step: number | null; title: string; wide?: boolean; children: ReactNode }) {
  const layout = useLayout();
  return (
    <main className={screenClass(layout, props.wide)}>
      <BrandHeader layout={layout} aside={props.step !== null ? <p className="amount text-base text-text-muted">Étape {props.step} sur 6</p> : undefined} />
      <h1 className={`${layout === "shell" ? "text-[28px] leading-tight" : "text-3xl"} font-semibold text-text-primary`}>{props.title}</h1>
      {props.children}
    </main>
  );
}

/** Zone basse : actions principales (pouce sur mobile). */
export function BottomActions({ children }: { children: ReactNode }) {
  return <div data-actions className="mt-auto flex flex-col gap-2 pt-4">{children}</div>;
}

export function Question({ children }: { children: ReactNode }) {
  return <p className="text-base font-semibold text-text-primary">{children}</p>;
}

export function Message({ tone, children }: { tone: "pending" | "warning" | "info"; children: ReactNode }) {
  const color = tone === "pending" ? "text-status-pending" : tone === "warning" ? "text-status-warning" : "text-text-body";
  return (
    <p role={tone === "info" ? "status" : "alert"} className={`text-base ${color}`}>
      {children}
    </p>
  );
}
