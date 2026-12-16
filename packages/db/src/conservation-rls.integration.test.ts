import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withOrgContext, type ContextRole } from "./org-context.js";
import { conservationNotices } from "./schema/index.js";
import { appDb, ownerDb, seedOrg, type SeededOrg } from "./test-helpers.js";

/* Avis de conservation (T4.3 1b, ADR-048) : cloisonnement et rôles. */
const owner = ownerDb();
const app = appDb();
let A: SeededOrg;
let B: SeededOrg;
const as = <T>(o: SeededOrg, role: ContextRole, fn: Parameters<typeof withOrgContext<T>>[2]) =>
  withOrgContext(app.db, { orgId: o.orgId, role, ...(role === "SYSTEM" ? {} : { userId: role === "FIELD" ? o.fieldId : o.adminId }) }, fn);
/** Message de PostgreSQL (Drizzle l'enveloppe dans « Failed query »). */
const pgError = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    const err = e as { cause?: { message?: string }; message?: string };
    return err.cause?.message ?? err.message ?? "";
  }
  return "aucune erreur";
};
const item = { kind: "PHOTOS" as const, id: "00000000-0000-4000-8000-000000000001", count: 2, dueOn: "2027-01-20" };
const row = (o: SeededOrg) => ({ organizationId: o.orgId, createdOn: "2026-12-16", purgeOn: "2027-01-20", items: [item] });

beforeAll(async () => {
  A = await seedOrg(owner, "Avis A");
  B = await seedOrg(owner, "Avis B");
});
afterAll(async () => {
  await app.close();
  await owner.close();
});

describe("conservation_notices", () => {
  it("SYSTEM insère et modifie dans son entreprise seulement", async () => {
    const [n] = await as(A, "SYSTEM", (tx) => tx.insert(conservationNotices).values(row(A)).returning());
    expect(n?.emailStatus).toBe("A_ENVOYER");
    await expect(as(A, "SYSTEM", (tx) => tx.insert(conservationNotices).values(row(B)))).rejects.toThrow();
    const upd = await as(B, "SYSTEM", (tx) => tx.update(conservationNotices).set({ cancelledAt: new Date() }).where(sql`true`).returning());
    expect(upd).toHaveLength(0);
  });

  it("A ne lit pas les avis de B ; ADMIN lit, ne peut ni insérer ni modifier", async () => {
    await as(B, "SYSTEM", (tx) => tx.insert(conservationNotices).values(row(B)));
    const seenA = await as(A, "ADMIN", (tx) => tx.select().from(conservationNotices));
    expect(seenA.every((n) => n.organizationId === A.orgId)).toBe(true);
    expect(seenA.length).toBeGreaterThan(0);
    await expect(as(A, "ADMIN", (tx) => tx.insert(conservationNotices).values(row(A)))).rejects.toThrow();
    const upd = await as(A, "ADMIN", (tx) => tx.update(conservationNotices).set({ cancelledAt: new Date() }).where(sql`true`).returning());
    expect(upd).toHaveLength(0);
  });

  it("FIELD ne lit rien", async () => {
    expect(await as(A, "FIELD", (tx) => tx.select().from(conservationNotices))).toHaveLength(0);
  });

  it("aucun avis ne se supprime, même pour le propriétaire de la base", async () => {
    await expect(owner.db.execute(sql`delete from conservation_notices where organization_id = ${A.orgId}`)).rejects.toThrow();
  });

  it("orgs_with_conservation_work et purge_unconfirmed_accounts refusent hors SYSTEM", async () => {
    expect(await pgError(as(A, "ADMIN", (tx) => tx.execute(sql`select conservation_private.orgs_with_conservation_work(now())`)))).toMatch(/Réservé/);
    expect(await pgError(as(A, "ADMIN", (tx) => tx.execute(sql`select * from auth_private.purge_unconfirmed_accounts(now())`)))).toMatch(/Réservé/);
  });

  it("purge_unconfirmed_accounts refuse une horloge dans le futur", async () => {
    expect(await pgError(as(A, "SYSTEM", (tx) => tx.execute(sql`select * from auth_private.purge_unconfirmed_accounts(now() + interval '1 day')`)))).toMatch(/futur/);
  });
});
