import { and, eq, isNotNull, sql } from "drizzle-orm";
import type { Tx } from "./org-context.js";
import { folderFileContents } from "./schema/folders.js";

/*
 * Rangement des octets des dossiers administratifs (T3.3 étape 2, ADR-042, comme `MediaStore` d'ADR-038). Seul code
 * qui touche `folder_file_contents` : le passage à un stockage objet en UE (T4.3) ne changera que ce fichier.
 * Les listes et les fiches ne lisent jamais les octets ; aucun téléchargement public.
 */
export interface FolderStore {
  put(tx: Tx, fileId: string, bytes: Buffer): Promise<void>;
  /** null si absent ou effacé. Lecture réservée au dirigeant et aux tâches de fond (RLS). */
  get(tx: Tx, fileId: string): Promise<Buffer | null>;
  /** Efface les octets en gardant la ligne : seulement sous SYSTEM (déclencheur). */
  purge(tx: Tx, fileId: string, now: Date): Promise<void>;
}

export class PostgresFolderStore implements FolderStore {
  async put(tx: Tx, fileId: string, bytes: Buffer): Promise<void> {
    await tx.insert(folderFileContents).values({ fileId, organizationId: sql`nullif(current_setting('app.org_id', true), '')::uuid`, content: bytes });
  }

  async get(tx: Tx, fileId: string): Promise<Buffer | null> {
    const rows = await tx.select({ content: folderFileContents.content }).from(folderFileContents).where(eq(folderFileContents.fileId, fileId)).limit(1);
    return rows[0]?.content ?? null;
  }

  async purge(tx: Tx, fileId: string, now: Date): Promise<void> {
    await tx
      .update(folderFileContents)
      .set({ content: null, purgedAt: now })
      .where(and(eq(folderFileContents.fileId, fileId), isNotNull(folderFileContents.content)));
  }
}
