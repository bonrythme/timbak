import * as RadioGroupPrimitive from "@radix-ui/react-radio-group";
import type { ComponentProps } from "react";
import { cn } from "../../lib/utils.js";

export function RadioGroup({ className, ...props }: ComponentProps<typeof RadioGroupPrimitive.Root>) {
  return <RadioGroupPrimitive.Root className={cn("flex flex-col gap-2", className)} {...props} />;
}

/** Une option entière cliquable (≥ 48 px de haut), avec son libellé. */
export function RadioOption({ value, label, className, ...props }: ComponentProps<typeof RadioGroupPrimitive.Item> & { label: string }) {
  return (
    <RadioGroupPrimitive.Item
      value={value}
      className={cn(
        "flex min-h-12 w-full items-center gap-3 rounded-[var(--radius-inner)] border border-[var(--border-card)] bg-chrome-surface px-4 text-left text-base text-text-body outline-none focus-visible:border-accent-primary data-[state=checked]:border-accent-primary data-[state=checked]:text-text-primary",
        className,
      )}
      {...props}
    >
      <span className="flex size-5 shrink-0 items-center justify-center rounded-full border-2 border-text-muted" aria-hidden="true">
        <RadioGroupPrimitive.Indicator className="size-2.5 rounded-full bg-accent-primary" />
      </span>
      <span>{label}</span>
    </RadioGroupPrimitive.Item>
  );
}
