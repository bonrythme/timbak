import { and, eq, sql } from "drizzle-orm";
import type { Tx } from "../org-context.js";
import { einvoiceOutgoingFiles } from "../schema/index.js";

const ORG = sql`nullif(current_setting('app.org_id', true), '')::uuid`;

/** Fichiers officiels des factures électroniques émises (gardés 10 ans, jamais effacés par ce code). */
export const einvoiceOutgoingFileStore = {
  /** Gardé dès sa fabrication, avant le dépôt ; rejeu sans effet. */
  async put(tx: Tx, outgoingId: string, file: Buffer, sha256: string): Promise<void> {
    await tx.insert(einvoiceOutgoingFiles).values({ organizationId: ORG, outgoingId, content: file, sha256 }).onConflictDoNothing();
  },
  async getById(tx: Tx, id: string): Promise<Buffer | null> {
    const [r] = await tx.select({ b: einvoiceOutgoingFiles.content }).from(einvoiceOutgoingFiles).where(and(eq(einvoiceOutgoingFiles.id, id), eq(einvoiceOutgoingFiles.organizationId, ORG)));
    return r?.b ? Buffer.from(r.b) : null;
  },
};
