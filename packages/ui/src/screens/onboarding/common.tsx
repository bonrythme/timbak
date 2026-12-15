import type { ReactNode } from "react";

/** Écran du parcours : étape n sur 6, un titre, une question, le bouton principal en bas. */
export function StepScreen(props: { step: number | null; title: string; wide?: boolean; children: ReactNode }) {
  return (
    <main className={`mx-auto flex min-h-screen w-full ${props.wide ? "max-w-md md:max-w-5xl" : "max-w-md"} flex-col gap-6 p-6 pb-[max(1.5rem,env(safe-area-inset-bottom))]`}>
      <div className="flex items-center justify-between">
        <p className="text-base font-semibold tracking-wide text-text-muted">Timbak</p>
        {props.step !== null && <p className="amount text-base text-text-muted">Étape {props.step} sur 6</p>}
      </div>
      <h1 className="text-3xl font-semibold text-text-primary">{props.title}</h1>
      {props.children}
    </main>
  );
}

/** Zone basse : actions principales (pouce sur mobile). */
export function BottomActions({ children }: { children: ReactNode }) {
  return <div className="mt-auto flex flex-col gap-2 pt-4">{children}</div>;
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
