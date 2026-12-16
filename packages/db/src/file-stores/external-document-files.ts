import { and, eq, isNull, sql } from "drizzle-orm";
import type { Tx } from "../org-context.js";
import { externalDocumentFiles } from "../schema/index.js";

const ORG = sql`nullif(current_setting('app.org_id', true), '')::uuid`;

/** Octets des versions des documents importés et signés (T3.3, ADR-041) ; effaçables sous SYSTEM (ADR-048). */
export const externalDocumentFileStore = {
  async put(tx: Tx, versionId: string, pdf: Uint8Array): Promise<void> {
    await tx.insert(externalDocumentFiles).values({ versionId, organizationId: ORG, content: Buffer.from(pdf) });
  },
  /** null si effacée ou absente. */
  async get(tx: Tx, versionId: string): Promise<Buffer | null> {
    const [r] = await tx.select({ b: externalDocumentFiles.content }).from(externalDocumentFiles).where(and(eq(externalDocumentFiles.versionId, versionId), eq(externalDocumentFiles.organizationId, ORG)));
    return r?.b ? Buffer.from(r.b) : null;
  },
  /** Efface les octets une fois (tâches de fond seulement, garde en base) ; false si déjà effacée. */
  async purge(tx: Tx, versionId: string, now: Date): Promise<boolean> {
    const r = await tx
      .update(externalDocumentFiles)
      .set({ content: null, purgedAt: now })
      .where(and(eq(externalDocumentFiles.versionId, versionId), eq(externalDocumentFiles.organizationId, ORG), isNull(externalDocumentFiles.purgedAt)))
      .returning({ v: externalDocumentFiles.versionId });
    return r.length > 0;
  },
};
