import type { CompanyDirectory, DirectoryResult } from "./sirene.js";

/** SIRET fictifs (clé valide, préfixe 999 inexistant à l'INSEE) pour le développement et les tests de bout en bout. */
export const FAKE_SIRETS = {
  plombierReunion: "99900000100019",
  boutiqueMetropole: "99900000200017",
  masque: "99900000300015",
  ferme: "99900000400013",
  ancienne: "99900000500010",
} as const;

const FIXTURES: Record<string, DirectoryResult> = {
  [FAKE_SIRETS.plombierReunion]: {
    status: "FOUND",
    identity: {
      siret: FAKE_SIRETS.plombierReunion,
      legalName: "PLOMBERIE DU LAGON",
      addressLine1: "12 RUE DES LILAS",
      addressLine2: null,
      postalCode: "97400",
      city: "SAINT-DENIS",
      legalFormCode: "1000",
      nafCode: "43.22A",
      nafNomenclature: "NAFRev2",
    },
    activityStart: "2025-03-01",
  },
  [FAKE_SIRETS.boutiqueMetropole]: {
    status: "FOUND",
    identity: {
      siret: FAKE_SIRETS.boutiqueMetropole,
      legalName: "LA BOUTIQUE DE CLAIRE",
      addressLine1: "3 PLACE DU MARCHE",
      addressLine2: null,
      postalCode: "69002",
      city: "LYON",
      legalFormCode: "5499",
      nafCode: "47.71Z",
      nafNomenclature: "NAFRev2",
    },
    activityStart: "2018-09-01",
  },
  [FAKE_SIRETS.masque]: {
    status: "MASKED",
    identity: { siret: FAKE_SIRETS.masque, postalCode: "33000", city: "BORDEAUX", legalFormCode: "1000", addressLine2: null },
    activityStart: "2024-02-12",
  },
  [FAKE_SIRETS.ferme]: {
    status: "CLOSED",
    identity: { siret: FAKE_SIRETS.ferme, legalName: "ANCIEN ATELIER", addressLine1: "1 RUE HAUTE", addressLine2: null, postalCode: "44000", city: "NANTES", legalFormCode: "5710" },
    activityStart: "2010-01-01",
  },
  [FAKE_SIRETS.ancienne]: {
    status: "FOUND",
    identity: {
      siret: FAKE_SIRETS.ancienne,
      legalName: "MENUISERIE MARTIN",
      addressLine1: "8 CHEMIN DU MOULIN",
      addressLine2: null,
      postalCode: "21000",
      city: "DIJON",
      legalFormCode: "5499",
      nafCode: "16.23Z",
      nafNomenclature: "NAFRev2",
    },
    activityStart: "1987-06-01",
  },
};

export function createFakeDirectory(): CompanyDirectory {
  return { lookup: async (siret) => FIXTURES[siret] ?? { status: "NOT_FOUND" } };
}
