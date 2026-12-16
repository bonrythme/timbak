import { and, eq, sql } from "drizzle-orm";
import type { Tx } from "../org-context.js";
import { quoteDocuments } from "../schema/index.js";

const ORG = sql`nullif(current_setting('app.org_id', true), '')::uuid`;

/** PDF des devis signés : écrit une fois à la signature, jamais effacé. */
export const quotePdfs = {
  async put(tx: Tx, quoteId: string, pdf: Buffer, sha256: string): Promise<void> {
    await tx.insert(quoteDocuments).values({ organizationId: ORG, quoteId, pdf, sha256 });
  },
  async get(tx: Tx, quoteId: string): Promise<Buffer | null> {
    const [r] = await tx.select({ pdf: quoteDocuments.pdf }).from(quoteDocuments).where(and(eq(quoteDocuments.quoteId, quoteId), eq(quoteDocuments.organizationId, ORG)));
    return r ? Buffer.from(r.pdf) : null;
  },
};
