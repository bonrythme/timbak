import type { ReactNode } from "react";

/** Écran centré, une seule intention. */
export function Screen({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-md flex-col justify-center gap-6 p-6">
      <p className="text-base font-semibold tracking-wide text-text-muted">Timbak</p>
      <h1 className="text-3xl font-semibold text-text-primary">{title}</h1>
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
    <button type="button" onClick={onClick} className="min-h-12 w-full text-base text-accent-primary underline-offset-4 hover:underline">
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
