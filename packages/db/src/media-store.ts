import { eq, sql } from "drizzle-orm";
import type { Tx } from "./org-context.js";
import { fieldReportContents } from "./schema/missions.js";

/*
 * Rangement des octets des remontées terrain (T3.1, ADR-038, garde-fou 1 de Nicolas). Seul code qui touche
 * `field_report_contents` (test de frontière) : le passage à un stockage objet en UE (T4.3) ne changera que ce fichier.
 * Les listes et les fiches ne lisent jamais les octets.
 */
export interface MediaStore {
  put(tx: Tx, reportId: string, bytes: Buffer): Promise<void>;
  /** null si absent (jamais reçu, ou effacé par la purge). Lecture réservée au dirigeant et aux tâches de fond. */
  get(tx: Tx, reportId: string): Promise<Buffer | null>;
  delete(tx: Tx, reportId: string): Promise<void>;
}

export class PostgresMediaStore implements MediaStore {
  async put(tx: Tx, reportId: string, bytes: Buffer): Promise<void> {
    // Sans RETURNING : le salarié dépose mais ne relit pas (aucune politique de lecture pour lui).
    await tx.insert(fieldReportContents).values({ reportId, organizationId: sql`nullif(current_setting('app.org_id', true), '')::uuid`, content: bytes });
  }

  async get(tx: Tx, reportId: string): Promise<Buffer | null> {
    const rows = await tx.select({ content: fieldReportContents.content }).from(fieldReportContents).where(eq(fieldReportContents.reportId, reportId)).limit(1);
    return rows[0]?.content ?? null;
  }

  async delete(tx: Tx, reportId: string): Promise<void> {
    await tx.delete(fieldReportContents).where(eq(fieldReportContents.reportId, reportId));
  }
}
