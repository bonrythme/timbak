import { Screen } from "../components/ui.js";

/** Réglages regroupés (T4.4, ADR-050) : des liens vers les écrans de réglage qui existent déjà, rien de nouveau. */
export type ReglageId = "entreprise" | "taux" | "signature" | "devis" | "factures" | "planning" | "recues" | "pieces" | "lien-demande" | "adresse-transfert";

export const REGLAGES: { id: ReglageId; label: string }[] = [
  { id: "entreprise", label: "Mon entreprise" },
  { id: "taux", label: "Taux et cotisations" },
  { id: "signature", label: "Ma signature et mon tampon" },
  { id: "devis", label: "Réglages des devis" },
  { id: "factures", label: "Réglages des factures" },
  { id: "planning", label: "Réglages du planning" },
  { id: "recues", label: "Factures électroniques" },
  { id: "pieces", label: "Listes de pièces" },
  { id: "lien-demande", label: "Lien de demande" },
  { id: "adresse-transfert", label: "Adresse de transfert" },
];

export function Reglages(props: { onOpen: (id: ReglageId) => void }) {
  return (
    <Screen title="Réglages">
      <ul className="flex flex-col gap-2">
        {REGLAGES.map((r) => (
          <li key={r.id}>
            <button
              type="button"
              onClick={() => props.onOpen(r.id)}
              className="flex min-h-12 w-full items-center rounded-[var(--radius-lg)] border border-line bg-surface px-4 py-3 text-left text-base text-primary transition-colors duration-150 hover:border-line-hover hover:bg-hover"
            >
              {r.label}
            </button>
          </li>
        ))}
      </ul>
    </Screen>
  );
}
