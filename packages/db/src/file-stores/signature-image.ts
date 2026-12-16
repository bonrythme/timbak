import { and, eq, isNull, sql } from "drizzle-orm";
import type { Tx } from "../org-context.js";
import { leaderSignatures } from "../schema/index.js";

const ORG = sql`nullif(current_setting('app.org_id', true), '')::uuid`;

/** Image de la signature du dirigeant (ADR-016) : jamais effacée, remplacée (`replaced_at`) seulement. */
export const signatureImages = {
  async put(tx: Tx, v: { organizationId: string; userId: string; image: Buffer; source: "DRAWN" | "PHOTO"; sha256: string; now: Date }): Promise<{ source: string; createdAt: Date }> {
    await tx.update(leaderSignatures).set({ replacedAt: v.now }).where(isNull(leaderSignatures.replacedAt));
    const [row] = await tx
      .insert(leaderSignatures)
      .values({ organizationId: v.organizationId, userId: v.userId, imagePng: v.image, source: v.source, sha256: v.sha256, createdAt: v.now })
      .returning({ source: leaderSignatures.source, createdAt: leaderSignatures.createdAt });
    return row!;
  },
  /** Signature en cours (null s'il n'y en a pas). */
  async current(tx: Tx): Promise<{ id: string; png: Buffer } | null> {
    const [r] = await tx.select({ id: leaderSignatures.id, png: leaderSignatures.imagePng }).from(leaderSignatures).where(and(isNull(leaderSignatures.replacedAt), eq(leaderSignatures.organizationId, ORG)));
    return r ? { id: r.id, png: Buffer.from(r.png) } : null;
  },
};
