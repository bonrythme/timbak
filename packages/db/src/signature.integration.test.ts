import { createHash } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withOrgContext } from "./org-context.js";
import { leaderSignatures } from "./schema/index.js";
import { appDb, ownerDb, seedOrg, type SeededOrg } from "./test-helpers.js";

const owner = ownerDb();
const app = appDb();
let A: SeededOrg;
let B: SeededOrg;

const png = (size = 64) => Buffer.alloc(size, 7);
const row = (o: SeededOrg, image = png(), userId = o.adminId) => ({
  organizationId: o.orgId,
  userId,
  imagePng: image,
  source: "DRAWN" as const,
  sha256: createHash("sha256").update(image).digest("hex"),
});
const asAdmin = (o: SeededOrg) => ({ orgId: o.orgId, userId: o.adminId, role: "ADMIN" as const });
const asField = (o: SeededOrg) => ({ orgId: o.orgId, userId: o.fieldId, role: "FIELD" as const });

async function fails(p: Promise<unknown>): Promise<void> {
  await expect(p).rejects.toThrow();
}

beforeAll(async () => {
  A = await seedOrg(owner, "A");
  B = await seedOrg(owner, "B");
  await withOrgContext(app.db, asAdmin(A), (tx) => tx.insert(leaderSignatures).values(row(A)));
});

afterAll(async () => {
  await app.close();
  await owner.close();
});

describe("signature du dirigeant : cloisonnement entreprise + rôle", () => {
  it("le dirigeant de A relit sa signature, octet pour octet", async () => {
    const rows = await withOrgContext(app.db, asAdmin(A), (tx) => tx.select().from(leaderSignatures));
    expect(rows).toHaveLength(1);
    expect(Buffer.from(rows[0]!.imagePng).equals(png())).toBe(true);
  });

  it("le dirigeant de B ne la voit pas et ne peut pas écrire chez A", async () => {
    const rows = await withOrgContext(app.db, asAdmin(B), (tx) => tx.select().from(leaderSignatures));
    expect(rows).toHaveLength(0);
    await fails(withOrgContext(app.db, asAdmin(B), (tx) => tx.insert(leaderSignatures).values(row(A))));
  });

  it("un salarié de la même entreprise ne lit rien et n'écrit rien (même si une route se trompait)", async () => {
    const rows = await withOrgContext(app.db, asField(A), (tx) => tx.select().from(leaderSignatures));
    expect(rows).toHaveLength(0);
    await fails(withOrgContext(app.db, asField(A), (tx) => tx.insert(leaderSignatures).values(row(A, png(65)))));
    const none = await withOrgContext(app.db, { orgId: A.orgId, role: "" as never }, (tx) => tx.select().from(leaderSignatures));
    expect(none).toHaveLength(0);
  });

  it("une seule signature active : la remplacer garde l'ancienne", async () => {
    await fails(withOrgContext(app.db, asAdmin(A), (tx) => tx.insert(leaderSignatures).values(row(A, png(66)))));
    await withOrgContext(app.db, asAdmin(A), async (tx) => {
      await tx.update(leaderSignatures).set({ replacedAt: new Date() }).where(sql`${leaderSignatures.replacedAt} IS NULL`);
      await tx.insert(leaderSignatures).values(row(A, png(66)));
    });
    const rows = await withOrgContext(app.db, asAdmin(A), (tx) => tx.select().from(leaderSignatures));
    expect(rows).toHaveLength(2);
    expect(rows.filter((r) => r.replacedAt === null)).toHaveLength(1);
  });

  it("ni modification de l'image ni suppression, même pour le propriétaire", async () => {
    await fails(withOrgContext(app.db, asAdmin(A), (tx) => tx.update(leaderSignatures).set({ imagePng: png(70) })));
    await fails(withOrgContext(app.db, asAdmin(A), (tx) => tx.update(leaderSignatures).set({ source: "PHOTO" })));
    await fails(
      withOrgContext(app.db, asAdmin(A), (tx) => tx.update(leaderSignatures).set({ replacedAt: new Date() }).where(sql`${leaderSignatures.replacedAt} IS NOT NULL`)),
    );
    await fails(withOrgContext(app.db, asAdmin(A), (tx) => tx.delete(leaderSignatures)));
    await fails(owner.db.update(leaderSignatures).set({ imagePng: png(71) }).where(eq(leaderSignatures.organizationId, A.orgId)));
    await fails(owner.db.delete(leaderSignatures).where(eq(leaderSignatures.organizationId, A.orgId)));
    await fails(owner.db.execute(sql`TRUNCATE leader_signatures`));
  });

  it("contrôles : utilisateur d'une autre entreprise, image trop lourde, empreinte mal formée", async () => {
    await fails(owner.db.insert(leaderSignatures).values(row(B, png(), A.adminId)));
    await fails(owner.db.insert(leaderSignatures).values(row(B, png(204_801))));
    await fails(owner.db.insert(leaderSignatures).values({ ...row(B), sha256: "abc" }));
    await owner.db.insert(leaderSignatures).values(row(B, png(204_800)));
  });
});
