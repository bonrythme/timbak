import { FIELD_AI_CLAIM_STALE_MS, MAX_FIELD_AI_ATTEMPTS, type AiVerdict, type FileMime, type PieceCheck } from "@timbak/shared";
import { and, eq, sql } from "drizzle-orm";
import type { FolderStore } from "./folder-store.js";
import type { Db, Tx } from "./org-context.js";
import { folderFiles, folderPieces } from "./schema/folders.js";

/*
 * Avis automatique sur les fichiers déposés (T3.3 étape 2, ADR-042), sous SYSTEM. Comme les vocaux (ADR-040) : prise
 * unique (`EN_COURS`, reprise après 10 min), 3 essais au plus, délais en base. L'avis ne change jamais l'état de la
 * pièce : seul le dirigeant accepte ou fait refaire.
 */
const ts = (d: Date) => sql`${d.toISOString()}::timestamptz`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const f = folderFiles;
const claimable = (now: Date) =>
  sql`(${f.aiStatus} = 'A_FAIRE' AND (${f.nextRetryAt} IS NULL OR ${f.nextRetryAt} <= ${ts(now)})) OR (${f.aiStatus} = 'EN_COURS' AND ${f.aiClaimedAt} < ${ts(new Date(now.getTime() - FIELD_AI_CLAIM_STALE_MS))})`;

export interface ClaimedFileCheck {
  fileId: string;
  mime: FileMime;
  attempts: number;
  reruns: number;
  label: string;
  instructions: string | null;
  checks: PieceCheck[];
  content: Buffer | null;
}

export async function claimFileCheck(tx: Tx, fileId: string, now: Date, store: FolderStore): Promise<ClaimedFileCheck | null> {
  if (!UUID.test(fileId)) return null;
  const [row] = await tx
    .update(f)
    .set({ aiStatus: "EN_COURS", aiClaimedAt: now, aiAttempts: sql`${f.aiAttempts} + 1`, nextRetryAt: null })
    .where(and(eq(f.id, fileId), sql`${f.purgedAt} IS NULL`, sql`${f.aiAttempts} < ${MAX_FIELD_AI_ATTEMPTS}`, sql`(${claimable(now)})`))
    .returning({ mime: f.mime, attempts: f.aiAttempts, reruns: f.aiReruns, pieceId: f.pieceId });
  if (!row) return null;
  const [p] = await tx.select({ label: folderPieces.label, instructions: folderPieces.instructions, checks: folderPieces.checks }).from(folderPieces).where(eq(folderPieces.id, row.pieceId));
  return { fileId, mime: row.mime, attempts: row.attempts, reruns: row.reruns, label: p!.label, instructions: p!.instructions, checks: p!.checks, content: await store.get(tx, fileId) };
}

/** Avis rendu (format vérifié par l'appelant). */
export async function saveFileCheck(tx: Tx, fileId: string, v: { verdict: AiVerdict; motif: string }): Promise<void> {
  await tx
    .update(f)
    .set({ aiStatus: "FAITE", aiVerdict: v.verdict, aiMotif: v.motif || null, aiClaimedAt: null, nextRetryAt: null })
    .where(and(eq(f.id, fileId), eq(f.aiStatus, "EN_COURS")));
}

/**
 * Prise rendue : nouvel essai plus tard (`A_FAIRE` + délai), échec définitif (`ECHEC`) ou avis sauté au plafond du
 * mois (`SAUTEE`). Au plafond, un « Recontrôler » ne compte pas : il reste possible.
 */
export async function releaseFileCheck(tx: Tx, fileId: string, r: { status: "A_FAIRE" | "ECHEC" | "SAUTEE"; retryAt: Date | null; refundRerun?: boolean }): Promise<void> {
  await tx
    .update(f)
    .set({
      aiStatus: r.status,
      aiClaimedAt: null,
      nextRetryAt: r.retryAt,
      ...(r.status === "SAUTEE" ? { aiAttempts: sql`greatest(${f.aiAttempts} - 1, 0)` } : {}),
      ...(r.refundRerun ? { aiReruns: sql`greatest(${f.aiReruns} - 1, 0)` } : {}),
    })
    .where(and(eq(f.id, fileId), eq(f.aiStatus, "EN_COURS")));
}

/** Prises abandonnées au dernier essai (processus arrêté pendant l'appel) : échec, plus rien à reprendre. */
export async function failExhaustedFileChecks(tx: Tx, now: Date): Promise<void> {
  await tx
    .update(f)
    .set({ aiStatus: "ECHEC", aiClaimedAt: null })
    .where(and(eq(f.aiStatus, "EN_COURS"), sql`${f.aiClaimedAt} < ${ts(new Date(now.getTime() - FIELD_AI_CLAIM_STALE_MS))}`, sql`${f.aiAttempts} >= ${MAX_FIELD_AI_ATTEMPTS}`));
}

/** Fichiers à (re)mettre en file : reçus il y a moins de 7 jours, à faire et dus, ou prise abandonnée. */
export async function listFilesToCheck(tx: Tx, now: Date): Promise<string[]> {
  const rows = await tx
    .select({ id: f.id })
    .from(f)
    .where(and(sql`${f.purgedAt} IS NULL`, sql`${f.receivedAt} > ${ts(new Date(now.getTime() - 7 * 86_400_000))}`, sql`${f.aiAttempts} < ${MAX_FIELD_AI_ATTEMPTS}`, sql`(${claimable(now)})`));
  return rows.map((r) => r.id);
}

/** Entreprises ayant un avis à faire ou une relance possible (fonction `folderjobs_private`, SYSTEM seulement). */
export async function listOrgsWithFolderWork(db: Db, now: Date): Promise<string[]> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.role', 'SYSTEM', true)`);
    const rows = await tx.execute<{ id: string }>(sql`select o as id from folderjobs_private.orgs_with_folder_work(${ts(now)}) o`);
    return rows.map((r) => r.id);
  });
}
