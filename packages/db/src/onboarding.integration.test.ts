import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withOrgContext } from "./org-context.js";
import { companyMemory, organizations, organizationTaxSettings } from "./schema/index.js";
import { appDb, ownerDb, seedOrg, type SeededOrg } from "./test-helpers.js";

const owner = ownerDb();
const app = appDb();
let A: SeededOrg;
let B: SeededOrg;

const settings = (o: SeededOrg, confirmedBy = o.adminId) => ({
  organizationId: o.orgId,
  territory: "FR_METRO" as const,
  isMicro: false,
  microActivity: null,
  cfpCategory: null,
  vlOption: null,
  activityStart: null,
  chargesVat: "NO" as const,
  confirmedRates: [],
  confirmedBy,
});
const memory = (o: SeededOrg) => ({ organizationId: o.orgId, data: { offers: [] }, updatedBy: o.adminId });

/** Une erreur PostgreSQL (droits, RLS, contrainte, déclencheur) : la promesse doit échouer. */
async function fails(p: Promise<unknown>): Promise<void> {
  await expect(p).rejects.toThrow();
}

beforeAll(async () => {
  A = await seedOrg(owner, "A");
  B = await seedOrg(owner, "B");
  for (const o of [A, B]) {
    await withOrgContext(app.db, { orgId: o.orgId, role: "ADMIN" }, async (tx) => {
      await tx.insert(organizationTaxSettings).values(settings(o));
      await tx.insert(companyMemory).values(memory(o));
    });
  }
});

afterAll(async () => {
  await app.close();
  await owner.close();
});

describe("parcours d'inscription : cloisonnement (RLS)", () => {
  it("B ne lit ni les taux confirmés ni la Mémoire de A", async () => {
    const [taxes, mem] = await withOrgContext(app.db, { orgId: B.orgId, role: "ADMIN" }, async (tx) => [
      await tx.select().from(organizationTaxSettings),
      await tx.select().from(companyMemory),
    ]);
    expect(taxes.every((r) => r.organizationId === B.orgId)).toBe(true);
    expect(taxes).toHaveLength(1);
    expect(mem.map((m) => m.organizationId)).toEqual([B.orgId]);
  });

  it("B ne peut pas écrire chez A", async () => {
    await fails(withOrgContext(app.db, { orgId: B.orgId, role: "ADMIN" }, (tx) => tx.insert(organizationTaxSettings).values(settings(A))));
    await fails(withOrgContext(app.db, { orgId: B.orgId, role: "ADMIN" }, (tx) => tx.insert(companyMemory).values({ ...memory(A), organizationId: A.orgId })));
    const updated = await withOrgContext(app.db, { orgId: B.orgId, role: "ADMIN" }, (tx) =>
      tx.update(organizations).set({ legalName: "Piratée" }).where(eq(organizations.id, A.orgId)).returning(),
    );
    expect(updated).toEqual([]);
    const mem = await withOrgContext(app.db, { orgId: B.orgId, role: "ADMIN" }, (tx) =>
      tx.update(companyMemory).set({ data: { piraté: true } }).where(eq(companyMemory.organizationId, A.orgId)).returning(),
    );
    expect(mem).toEqual([]);
  });

  it("une confirmation ne se modifie ni ne se supprime, même par le propriétaire", async () => {
    await fails(withOrgContext(app.db, { orgId: A.orgId, role: "ADMIN" }, (tx) => tx.update(organizationTaxSettings).set({ chargesVat: "YES" })));
    await fails(withOrgContext(app.db, { orgId: A.orgId, role: "ADMIN" }, (tx) => tx.delete(organizationTaxSettings)));
    await fails(owner.db.update(organizationTaxSettings).set({ chargesVat: "YES" }).where(eq(organizationTaxSettings.organizationId, A.orgId)));
    await fails(owner.db.delete(organizationTaxSettings).where(eq(organizationTaxSettings.organizationId, A.orgId)));
    await fails(owner.db.execute(sql`truncate organization_tax_settings`));
  });

  it("une confirmation ne peut pas être signée par un utilisateur d'une autre entreprise", async () => {
    await fails(withOrgContext(app.db, { orgId: A.orgId, role: "ADMIN" }, (tx) => tx.insert(organizationTaxSettings).values(settings(A, B.adminId))));
  });

  it("réponses micro incohérentes refusées par la base", async () => {
    await fails(withOrgContext(app.db, { orgId: A.orgId, role: "ADMIN" }, (tx) => tx.insert(organizationTaxSettings).values({ ...settings(A), isMicro: true })));
  });

  it("identité : contrôles de forme en base", async () => {
    const set = (v: Partial<typeof organizations.$inferInsert>) =>
      withOrgContext(app.db, { orgId: A.orgId, role: "ADMIN" }, (tx) => tx.update(organizations).set(v).where(eq(organizations.id, A.orgId)));
    await fails(set({ identityConfirmedAt: new Date() }));
    await fails(set({ siret: "123" }));
    await fails(set({ postalCode: "974" }));
    await fails(set({ nafCode: "43.22A" }));
  });

  it("un même SIRET peut exister dans deux entreprises", async () => {
    for (const o of [A, B]) {
      await withOrgContext(app.db, { orgId: o.orgId, role: "ADMIN" }, (tx) => tx.update(organizations).set({ siret: "73282932000074" }).where(eq(organizations.id, o.orgId)));
    }
    const [a] = await owner.db.select({ siret: organizations.siret }).from(organizations).where(eq(organizations.id, A.orgId));
    expect(a?.siret).toBe("73282932000074");
  });
});
