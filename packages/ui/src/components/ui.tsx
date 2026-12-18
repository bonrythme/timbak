import type { ReactNode } from "react";
import { useLayout, type Layout } from "../shell/layout.js";
import { Logo, Mark } from "./brand.js";

/**
 * Marque en tête d'écran (T4.4) : logo centré à l'entrée (connexion, parcours), monogramme + « TIMBAK » sur téléphone,
 * rien sur ordinateur large (le logo est dans la barre latérale).
 */
export function BrandHeader({ layout, aside }: { layout: Layout; aside?: ReactNode }) {
  if (layout === "shell") return aside ? <div className="flex justify-end">{aside}</div> : null;
  if (layout === "entry")
    return (
      <div className="flex flex-col items-center gap-4">
        <Logo height={34} />
        {aside && <div className="self-end">{aside}</div>}
      </div>
    );
  return (
    <div className="flex items-center justify-between">
      <p className="flex items-center gap-2 text-base font-semibold tracking-wide text-text-secondary">
        <Mark size={20} decorative />
        TIMBAK
      </p>
      {aside}
    </div>
  );
}

/** Classes de la zone d'écran : colonne centrée (téléphone, entrée) ou zone de droite de la coque (ordinateur large). */
export function screenClass(layout: Layout, wide = false): string {
  return layout === "shell"
    ? "mx-auto flex w-full max-w-[1080px] flex-col gap-6 px-10 py-8"
    : `mx-auto flex min-h-screen w-full ${wide ? "max-w-md md:max-w-5xl" : "max-w-md"} flex-col gap-6 p-6 pb-[max(1.5rem,env(safe-area-inset-bottom))]`;
}

/** Écran centré, une seule intention. */
export function Screen({ title, children }: { title: string; children: ReactNode }) {
  const layout = useLayout();
  return (
    <main className={layout === "shell" ? screenClass(layout) : "mx-auto flex min-h-screen w-full max-w-md flex-col justify-center gap-6 p-6"}>
      <BrandHeader layout={layout} />
      <h1 className={`${layout === "shell" ? "text-[28px] leading-tight" : "text-3xl"} font-semibold text-text-primary`}>{title}</h1>
      {children}
    </main>
  );
}

export function PrimaryButton({ children, disabled, type = "submit", onClick }: {
  children: ReactNode;
  disabled?: boolean;
  type?: "submit" | "button";
  onClick?: () => void;
}) {
  return (
    <button
      data-ui-button
      type={type}
      disabled={disabled}
      onClick={onClick}
      className="min-h-12 w-full rounded-full bg-accent-primary px-6 text-base font-semibold text-accent-on-primary hover:bg-accent-hover disabled:opacity-60"
    >
      {children}
    </button>
  );
}

export function SecondaryButton({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return (
    <button
      data-ui-button
      type="button"
      onClick={onClick}
      className="min-h-12 w-full rounded-full border border-[var(--border-strong)] px-6 text-base text-text-body hover:bg-chrome-hover"
    >
      {children}
    </button>
  );
}

export function LinkButton({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return (
    <button data-ui-button type="button" onClick={onClick} className="min-h-12 w-full text-base text-accent-primary underline-offset-4 hover:underline">
      {children}
    </button>
  );
}

export function Field(props: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: "text" | "email";
  inputMode?: "numeric" | "text" | "email";
  autoComplete?: string;
}) {
  return (
    <label className="flex flex-col gap-2 text-base text-text-body">
      {props.label}
      <input
        required
        type={props.type ?? "text"}
        inputMode={props.inputMode}
        autoComplete={props.autoComplete}
        value={props.value}
        onChange={(e) => props.onChange(e.target.value)}
        className="min-h-12 rounded-[16px] border border-[var(--border-card)] bg-chrome-surface px-4 text-base text-text-primary outline-none focus:border-accent-primary"
      />
    </label>
  );
}

export function Notice({ tone, children }: { tone: "info" | "warning"; children: ReactNode }) {
  return (
    <p role={tone === "warning" ? "alert" : "status"} className={tone === "warning" ? "text-base text-status-warning" : "text-base text-text-muted"}>
      {children}
    </p>
  );
}
