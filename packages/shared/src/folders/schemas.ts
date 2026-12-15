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
