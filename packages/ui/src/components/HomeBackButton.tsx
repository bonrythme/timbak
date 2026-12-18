import type { ComponentProps } from "react";
import { useLayout } from "../shell/layout.js";
import { Button } from "./shadcn/button.js";

/**
 * « Retour à l'accueil » (finition pilotes, 18/12) : inutile sur ordinateur large, où la barre latérale montre déjà
 * « Accueil » en permanence ; gardé tel quel en fenêtre étroite et sur téléphone.
 */
export function HomeBackButton(props: Omit<ComponentProps<typeof Button>, "variant">) {
  const layout = useLayout();
  if (layout === "shell") return null;
  return <Button variant="secondary" {...props} />;
}
