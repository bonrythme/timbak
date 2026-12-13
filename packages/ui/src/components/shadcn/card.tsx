import type { ComponentProps } from "react";
import { cn } from "../../lib/utils.js";

export function Card({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("flex flex-col gap-2 rounded-[var(--radius-card)] border border-[var(--border-card)] bg-chrome-surface p-6", className)} {...props} />;
}
