import { z } from "zod";

/**
 * Documents importés à signer (T3.3 étape 1, ADR-041). Limites décidées avec Nicolas le 15/12/2026.
 * `storedMaxBytes` : marge en base pour une version signée (aplatissement et réécriture peuvent faire grossir le fichier).
 */
export const EXTERNAL_DOC_LIMITS = Object.freeze({
  maxBytes: 10 * 1024 * 1024,
  storedMaxBytes: 20 * 1024 * 1024,
  maxPages: 50,
  maxPlacements: 50,
  maxVersions: 20,
  orgQuotaBytes: 500 * 1024 * 1024,
  titleMax: 120,
});

export const BLOCK_SIZE_NAMES = ["PETIT", "NORMAL", "GRAND"] as const;
export const BLOCK_KINDS = ["COMPLET", "PARAPHE"] as const;

/** Bloc posé : centre en fractions (0 à 1) de la page telle qu'affichée, origine en haut à gauche. */
export const placementSchema = z
  .object({
    page: z.number().int().min(1).max(EXTERNAL_DOC_LIMITS.maxPages),
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
    size: z.enum(BLOCK_SIZE_NAMES),
    kind: z.enum(BLOCK_KINDS),
  })
  .strict();
export type Placement = z.infer<typeof placementSchema>;

const sha256Hex = z.string().regex(/^[0-9a-f]{64}$/);

/**
 * Une validation = une version (plusieurs blocs, 1 au plus par page). On signe ce qu'on a vu : empreinte de la version
 * de départ et numéro de la dernière version connue de l'écran (bloque double clic et second onglet, même en partant
 * de l'original).
 */
export const documentSignRequestSchema = z
  .object({
    expectedSha256: sha256Hex,
    baseSeq: z.number().int().min(0),
    expectedLatestSeq: z.number().int().min(0),
    placements: z.array(placementSchema).min(1).max(EXTERNAL_DOC_LIMITS.maxPlacements),
  })
  .strict()
  .refine((r) => new Set(r.placements.map((p) => p.page)).size === r.placements.length, { message: "Un seul bloc par page." });
export type DocumentSignRequest = z.infer<typeof documentSignRequestSchema>;

export const EXTERNAL_DOC_STATES = ["IMPORTE", "SIGNE", "ENVOYE"] as const;
export type ExternalDocState = (typeof EXTERNAL_DOC_STATES)[number];

export const externalDocumentVersionDtoSchema = z
  .object({
    seq: z.number().int().min(0),
    baseSeq: z.number().int().min(0).nullable(),
    sha256: sha256Hex,
    byteSize: z.number().int().min(0),
    placementCount: z.number().int().min(0),
    signedAt: z.string().nullable(),
    purged: z.boolean(),
  })
  .strict();
export type ExternalDocumentVersionDto = z.infer<typeof externalDocumentVersionDtoSchema>;

export const externalDocumentListItemDtoSchema = z
  .object({
    id: z.uuid(),
    title: z.string(),
    clientId: z.uuid().nullable(),
    clientName: z.string().nullable(),
    state: z.enum(EXTERNAL_DOC_STATES),
    pageCount: z.number().int(),
    createdAt: z.string(),
    updatedAt: z.string(),
    archived: z.boolean(),
  })
  .strict();
export type ExternalDocumentListItemDto = z.infer<typeof externalDocumentListItemDtoSchema>;

export const externalDocumentDtoSchema = externalDocumentListItemDtoSchema
  .extend({ hasPriorSignature: z.boolean(), versions: z.array(externalDocumentVersionDtoSchema) })
  .strict();
export type ExternalDocumentDto = z.infer<typeof externalDocumentDtoSchema>;

/** Refus possibles à l'import, un message simple par cas à l'écran. */
export const IMPORT_REFUSALS = ["PAS_UN_PDF", "PDF_ILLISIBLE", "PDF_PROTEGE", "FORMULAIRE_DYNAMIQUE", "TROP_DE_PAGES", "TROP_GROS"] as const;
export type ImportRefusal = (typeof IMPORT_REFUSALS)[number];
