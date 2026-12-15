import { z } from "zod";

/** Plafonds des dossiers administratifs (T3.3 étape 2, ADR-042). */
export const FOLDER_LIMITS = Object.freeze({
  photoMaxBytes: 3 * 1024 * 1024,
  pdfMaxBytes: 10 * 1024 * 1024,
  signedMaxBytes: 20 * 1024 * 1024,
  filesPerPiece: 10,
  folderQuotaBytes: 200 * 1024 * 1024,
  orgQuotaBytes: 1024 * 1024 * 1024,
  depositsPerLinkPerDay: 40,
  linkDays: 30,
  labelMax: 80,
  instructionsMax: 300,
  reasonMax: 200,
  titleMax: 120,
  piecesMax: 30,
  aiMotifMax: 120,
});

export const PIECE_ACCEPT = ["PHOTO", "PDF", "LES_DEUX"] as const;
export type PieceAccept = (typeof PIECE_ACCEPT)[number];
export const PIECE_CHECKS = ["LISIBLE", "DATE_VISIBLE", "ADRESSE_VISIBLE"] as const;
export type PieceCheck = (typeof PIECE_CHECKS)[number];
export const PIECE_STATUSES = ["A_DEPOSER", "RECUE", "ACCEPTEE", "A_REFAIRE", "RETIREE"] as const;
export type PieceStatus = (typeof PIECE_STATUSES)[number];
export const FOLDER_STATES = ["A_COMPLETER", "A_VERIFIER", "COMPLET"] as const;
export type FolderState = (typeof FOLDER_STATES)[number];
export const FILE_SOURCES = ["CLIENT", "TERRAIN", "SIGNATURE", "DIRIGEANT"] as const;
export type FileSource = (typeof FILE_SOURCES)[number];
export const FILE_MIMES = ["image/jpeg", "image/png", "application/pdf"] as const;
export type FileMime = (typeof FILE_MIMES)[number];
export const AI_STATUSES = ["A_FAIRE", "EN_COURS", "FAITE", "ECHEC", "SAUTEE"] as const;
export type AiStatus = (typeof AI_STATUSES)[number];
export const AI_VERDICTS = ["OK", "A_VERIFIER", "ILLISIBLE"] as const;
export type AiVerdict = (typeof AI_VERDICTS)[number];

const oneLine = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((s) => !/[\u0000-\u001f\u007f\u2028\u2029]/.test(s), "caractère de contrôle");

export const pieceItemSchema = z
  .object({
    label: oneLine(FOLDER_LIMITS.labelMax),
    instructions: z.string().trim().max(FOLDER_LIMITS.instructionsMax),
    accept: z.enum(PIECE_ACCEPT),
    checks: z.array(z.enum(PIECE_CHECKS)).max(PIECE_CHECKS.length).refine((c) => new Set(c).size === c.length, "contrôle en double"),
  })
  .strict();
export type PieceItem = z.infer<typeof pieceItemSchema>;

export const pieceListWriteSchema = z
  .object({
    name: oneLine(FOLDER_LIMITS.labelMax),
    items: z.array(pieceItemSchema).min(1).max(FOLDER_LIMITS.piecesMax),
    catalogItemIds: z.array(z.uuid()).max(100),
  })
  .strict();
export type PieceListWrite = z.infer<typeof pieceListWriteSchema>;

/** Avis de l'assistant sur une pièce reçue : un simple avis, jamais une décision (ADR-042). */
export const aiVerdictSchema = z
  .object({
    verdict: z.enum(AI_VERDICTS),
    motif: z.string().max(FOLDER_LIMITS.aiMotifMax),
    dateVisible: z.boolean().nullable(),
    adresseVisible: z.boolean().nullable(),
  })
  .strict();
export type AiVerdictResult = z.infer<typeof aiVerdictSchema>;

// ——— Échanges avec l'écran du dirigeant (T3.3 étape 2, routes ADMIN) ———

export const pieceListDtoSchema = z
  .object({ id: z.uuid(), name: z.string(), items: z.array(pieceItemSchema), catalogItemIds: z.array(z.uuid()), archived: z.boolean() })
  .strict();
export type PieceListDto = z.infer<typeof pieceListDtoSchema>;

export const folderFileDtoSchema = z
  .object({
    id: z.uuid(),
    seq: z.number().int(),
    source: z.enum(FILE_SOURCES),
    mime: z.enum(FILE_MIMES),
    byteSize: z.number().int(),
    receivedAt: z.string(),
    setAside: z.boolean(),
    erased: z.boolean(),
    aiStatus: z.enum(AI_STATUSES),
    aiVerdict: z.enum(AI_VERDICTS).nullable(),
    aiMotif: z.string().nullable(),
    canRecheck: z.boolean(),
  })
  .strict();
export type FolderFileDto = z.infer<typeof folderFileDtoSchema>;

export const folderPieceDtoSchema = z
  .object({
    id: z.uuid(),
    label: z.string(),
    instructions: z.string(),
    accept: z.enum(PIECE_ACCEPT),
    checks: z.array(z.enum(PIECE_CHECKS)),
    status: z.enum(PIECE_STATUSES),
    redoReason: z.string().nullable(),
    files: z.array(folderFileDtoSchema),
  })
  .strict();
export type FolderPieceDto = z.infer<typeof folderPieceDtoSchema>;

export const folderDtoSchema = z
  .object({
    id: z.uuid(),
    title: z.string(),
    clientId: z.uuid(),
    clientName: z.string(),
    clientHasEmail: z.boolean(),
    quoteId: z.uuid().nullable(),
    quoteCancelled: z.boolean(),
    missionId: z.uuid().nullable(),
    state: z.enum(FOLDER_STATES),
    archived: z.boolean(),
    openedAt: z.string(),
    firstLinkSharedAt: z.string().nullable(),
    link: z.object({ expiresAt: z.string() }).strict().nullable(),
    pieces: z.array(folderPieceDtoSchema),
  })
  .strict();
export type FolderDto = z.infer<typeof folderDtoSchema>;

export const folderListItemDtoSchema = z
  .object({
    id: z.uuid(),
    title: z.string(),
    clientName: z.string(),
    state: z.enum(FOLDER_STATES),
    openedAt: z.string(),
    archived: z.boolean(),
    piecesAsked: z.number().int(),
    piecesAccepted: z.number().int(),
  })
  .strict();
export type FolderListItemDto = z.infer<typeof folderListItemDtoSchema>;

export const folderOpenRequestSchema = z
  .object({
    clientId: z.uuid(),
    title: oneLine(FOLDER_LIMITS.titleMax).optional(),
    listIds: z.array(z.uuid()).max(20),
    missionId: z.uuid().nullable().optional(),
  })
  .strict();
export type FolderOpenRequest = z.infer<typeof folderOpenRequestSchema>;

export const pieceDecisionRequestSchema = z.discriminatedUnion("decision", [
  /** `seenSeq` : dernier fichier vu par le dirigeant ; un fichier plus récent arrivé entre-temps → 409 FICHIER_NOUVEAU. */
  z.object({ decision: z.literal("ACCEPTER"), seenSeq: z.number().int().min(1).optional() }).strict(),
  z.object({ decision: z.literal("REFAIRE"), reason: oneLine(FOLDER_LIMITS.reasonMax) }).strict(),
]);
export type PieceDecisionRequest = z.infer<typeof pieceDecisionRequestSchema>;

/** Lien recalculé pour le dirigeant seulement (« Copier le lien »). */
export const folderLinkDtoSchema = z.object({ url: z.string(), expiresAt: z.string() }).strict();
export type FolderLinkDto = z.infer<typeof folderLinkDtoSchema>;

/** Email du lien de dépôt proposé au dirigeant (modèle fixe, adresse de la fiche client). */
export const depotEmailDraftSchema = z
  .object({
    to: z.string(),
    toName: z.string().nullable(),
    subject: z.string(),
    text: z.string(),
    pieces: z.array(z.object({ id: z.uuid(), label: z.string() }).strict()),
  })
  .strict();
export type DepotEmailDraft = z.infer<typeof depotEmailDraftSchema>;
export const depotEmailRequestSchema = z
  .object({
    to: z.email().max(254),
    subject: z.string().min(1).max(200),
    text: z.string().min(1).max(20_000),
    /** Enregistrer l'adresse sur la fiche du client. */
    saveEmailOnClient: z.boolean(),
  })
  .strict();
export type DepotEmailRequest = z.infer<typeof depotEmailRequestSchema>;
