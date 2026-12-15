import { z } from "zod";
import { clientDtoSchema } from "../quotes/schemas.js";

/* Fiche client, résumé de « Mes clients » et recherche globale (Classeur, ADR-043) : dirigeant seulement. */
export const OVERVIEW_SECTIONS = ["QUOTES", "INVOICES", "FOLDERS", "MISSIONS", "DOCUMENTS"] as const;
export type OverviewSection = (typeof OVERVIEW_SECTIONS)[number];
export const OVERVIEW_PREVIEW = 5;

const cents = z.number().int();

export const overviewLineSchema = z
  .object({
    id: z.uuid(),
    /** Numéro (devis, facture) ou titre (dossier, mission, document) ; `null` pour un brouillon sans numéro. */
    label: z.string().nullable(),
    /** État brut de la pièce (traduit à l'écran par les libellés existants). */
    state: z.string(),
    kind: z.string().nullable(),
    amountCents: cents.nullable(),
    /** Date utile : émission, signature, ouverture, date prévue… (AAAA-MM-JJ) ; `null` si aucune. */
    date: z.string().nullable(),
    archived: z.boolean(),
  })
  .strict();
export type OverviewLine = z.infer<typeof overviewLineSchema>;

export const overviewSectionSchema = z.object({ key: z.enum(OVERVIEW_SECTIONS), count: z.number().int(), lines: z.array(overviewLineSchema) }).strict();

export const clientOverviewDtoSchema = z
  .object({
    client: clientDtoSchema,
    totals: z.object({ year: z.number().int(), invoicedCents: cents, dueCents: cents, dueCount: z.number().int() }).strict(),
    sections: z.array(overviewSectionSchema),
  })
  .strict();
export type ClientOverviewDto = z.infer<typeof clientOverviewDtoSchema>;

export const clientSummarySchema = z
  .object({ clientId: z.uuid(), dueCount: z.number().int(), dueCents: cents, lastActivityAt: z.string().nullable() })
  .strict();
export type ClientSummary = z.infer<typeof clientSummarySchema>;

export const SEARCH_GROUPS = ["CLIENTS", "QUOTES", "INVOICES", "RECEIVED", "FOLDERS", "MISSIONS", "DOCUMENTS"] as const;
export type SearchGroup = (typeof SEARCH_GROUPS)[number];
export const SEARCH_LIMIT = 20;

export const searchItemSchema = z
  .object({
    id: z.uuid(),
    label: z.string(),
    detail: z.string().nullable(),
    state: z.string().nullable(),
    amountCents: cents.nullable(),
    /** Facture reçue dans une autre monnaie : le montant n'est pas en euros (ADR-032). */
    currency: z.string().nullable(),
    clientId: z.uuid().nullable(),
    archived: z.boolean(),
  })
  .strict();
export type SearchItem = z.infer<typeof searchItemSchema>;
export const searchResultDtoSchema = z.object({ groups: z.array(z.object({ key: z.enum(SEARCH_GROUPS), items: z.array(searchItemSchema) }).strict()) }).strict();
export type SearchResultDto = z.infer<typeof searchResultDtoSchema>;
