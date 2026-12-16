import { and, eq, sql } from "drizzle-orm";
import type { Tx } from "../org-context.js";
import { invoiceDocuments } from "../schema/index.js";

const ORG = sql`nullif(current_setting('app.org_id', true), '')::uuid`;

/** PDF des factures et avoirs émis : écrit une fois à l'émission, gardé 10 ans, jamais effacé. */
export const invoicePdfs = {
  async put(tx: Tx, invoiceId: string, pdf: Buffer, sha256: string): Promise<void> {
    await tx.insert(invoiceDocuments).values({ organizationId: ORG, invoiceId, pdf, sha256 });
  },
  async get(tx: Tx, invoiceId: string): Promise<Buffer | null> {
    const [r] = await tx.select({ pdf: invoiceDocuments.pdf }).from(invoiceDocuments).where(and(eq(invoiceDocuments.invoiceId, invoiceId), eq(invoiceDocuments.organizationId, ORG)));
    return r ? Buffer.from(r.pdf) : null;
  },
};
