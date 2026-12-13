import * as CheckboxPrimitive from "@radix-ui/react-checkbox";
import type { ComponentProps } from "react";
import { cn } from "../../lib/utils.js";

/** Case à cocher avec son libellé, cible ≥ 48 px. */
export function CheckboxOption({ label, className, ...props }: ComponentProps<typeof CheckboxPrimitive.Root> & { label: string }) {
  return (
    <CheckboxPrimitive.Root
      className={cn(
        "flex min-h-12 items-center gap-3 rounded-[var(--radius-inner)] border border-[var(--border-card)] bg-chrome-surface px-4 text-base text-text-body outline-none focus-visible:border-accent-primary data-[state=checked]:border-accent-primary data-[state=checked]:text-text-primary",
        className,
      )}
      {...props}
    >
      <span className="flex size-5 shrink-0 items-center justify-center rounded-[6px] border-2 border-text-muted" aria-hidden="true">
        <CheckboxPrimitive.Indicator className="size-2.5 rounded-[2px] bg-accent-primary" />
      </span>
      <span>{label}</span>
    </CheckboxPrimitive.Root>
  );
}
