import { and, eq, sql } from "drizzle-orm";
import type { Tx } from "../org-context.js";
import { receivedInvoiceFiles } from "../schema/index.js";

const ORG = sql`nullif(current_setting('app.org_id', true), '')::uuid`;

export interface ReceivedFileRow {
  kind: "ORIGINAL" | "LISIBLE";
  content: Buffer | null;
  mediaType: string;
}

/** Fichiers des factures reçues (pièces comptables, gardées 10 ans, jamais effacées par ce code). */
export const receivedInvoiceFileStore = {
  /** Origine et lisible ; le lisible identique à l'origine n'est pas recopié (`content` nul). Rejeu sans effet. */
  async put(tx: Tx, invoiceId: string, files: { kind: "ORIGINAL" | "LISIBLE"; content: Buffer | null; mediaType: string; sha256: string }[]): Promise<void> {
    await tx
      .insert(receivedInvoiceFiles)
      .values(files.map((f) => ({ organizationId: ORG, invoiceId, ...f })))
      .onConflictDoNothing();
  },
  async list(tx: Tx, invoiceId: string): Promise<ReceivedFileRow[]> {
    const rows = await tx
      .select({ kind: receivedInvoiceFiles.kind, content: receivedInvoiceFiles.content, mediaType: receivedInvoiceFiles.mediaType })
      .from(receivedInvoiceFiles)
      .where(and(eq(receivedInvoiceFiles.invoiceId, invoiceId), eq(receivedInvoiceFiles.organizationId, ORG)));
    return rows.map((r) => ({ kind: r.kind as ReceivedFileRow["kind"], content: r.content ? Buffer.from(r.content) : null, mediaType: r.mediaType }));
  },
  /** Octets d'un fichier par son identifiant (export comptable). */
  async getById(tx: Tx, id: string): Promise<Buffer | null> {
    const [r] = await tx.select({ b: receivedInvoiceFiles.content }).from(receivedInvoiceFiles).where(and(eq(receivedInvoiceFiles.id, id), eq(receivedInvoiceFiles.organizationId, ORG)));
    return r?.b ? Buffer.from(r.b) : null;
  },
};
