import type { TradePack } from "../onboarding/trade-pack.js";
import type { PieceItem, PieceListWrite } from "./schemas.js";

/**
 * Modèles de départ proposés au dirigeant (ADR-042) : de simples exemples qu'il
 * modifie à son goût, jamais présentés comme des listes imposées.
 */
const p = (label: string, accept: PieceItem["accept"], checks: PieceItem["checks"] = [], instructions = ""): PieceItem => ({
  label,
  instructions,
  accept,
  checks,
});

export const STARTER_LISTS: Readonly<Record<TradePack, readonly PieceListWrite[]>> = Object.freeze({
  CHANTIER: [
    {
      name: "Aide aux travaux de rénovation",
      items: [
        p("Avis d'imposition", "LES_DEUX", ["LISIBLE"]),
        p("Justificatif de domicile", "LES_DEUX", ["LISIBLE", "DATE_VISIBLE", "ADRESSE_VISIBLE"], "De moins de 3 mois."),
        p("Photo avant travaux", "PHOTO", ["LISIBLE"]),
        p("Devis signé", "PDF", ["LISIBLE"]),
      ],
      catalogItemIds: [],
    },
  ],
  INTERVENTION: [
    {
      name: "Intervention chez un particulier",
      items: [
        p("Justificatif de domicile", "LES_DEUX", ["LISIBLE", "ADRESSE_VISIBLE"]),
        p("Photo de l'appareil ou de l'installation", "PHOTO", ["LISIBLE"]),
        p("Attestation d'assurance du logement", "LES_DEUX", ["LISIBLE", "DATE_VISIBLE"]),
      ],
      catalogItemIds: [],
    },
  ],
  COMMANDE: [
    {
      name: "Commande sur mesure",
      items: [
        p("Plan ou croquis", "LES_DEUX", ["LISIBLE"]),
        p("Bon de commande signé", "PDF", ["LISIBLE", "DATE_VISIBLE"]),
      ],
      catalogItemIds: [],
    },
  ],
  DOSSIER: [
    {
      name: "Ouverture de dossier client",
      items: [
        p("Pièce d'identité", "LES_DEUX", ["LISIBLE"]),
        p("Justificatif de domicile", "LES_DEUX", ["LISIBLE", "DATE_VISIBLE", "ADRESSE_VISIBLE"], "De moins de 3 mois."),
        p("Mandat ou lettre de mission signé", "PDF", ["LISIBLE", "DATE_VISIBLE"]),
      ],
      catalogItemIds: [],
    },
  ],
});
