import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";
import { cn } from "../../lib/utils.js";

/** Bouton shadcn/ui aux couleurs de la charte : principal bleu arrondi, secondaire sobre, lien. Hauteur ≥ 48 px. */
export const buttonVariants = cva(
  "inline-flex min-h-12 items-center justify-center gap-2 rounded-full px-6 text-base font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-primary disabled:opacity-60",
  {
    variants: {
      variant: {
        primary: "w-full bg-accent-primary text-accent-on-primary hover:bg-accent-hover",
        secondary: "w-full border border-[var(--border-strong)] font-normal text-text-body hover:bg-chrome-hover",
        link: "w-full font-normal text-accent-primary underline-offset-4 hover:underline",
      },
    },
    defaultVariants: { variant: "primary" },
  },
);

export function Button({ className, variant, asChild = false, type = "button", ...props }: ComponentProps<"button"> & VariantProps<typeof buttonVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot : "button";
  return <Comp type={type} data-variant={variant ?? "primary"} className={cn(buttonVariants({ variant }), className)} {...props} />;
}
