import { randomBytes } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withOrgContext } from "./org-context.js";
import { loginCodes, organizations, pairingCodes, sessions, users } from "./schema/index.js";
import { appDb, countAs, ownerDb, seedOrg, type SeededOrg } from "./test-helpers.js";

const owner = ownerDb();
const app = appDb();
let A: SeededOrg;
let B: SeededOrg;

const later = () => new Date(Date.now() + 3_600_000);

async function seedAuthRows(o: SeededOrg): Promise<void> {
  await owner.db.insert(sessions).values({ organizationId: o.orgId, userId: o.adminId, tokenHash: randomBytes(32), expiresAt: later() });
  await owner.db.insert(loginCodes).values({ organizationId: o.orgId, userId: o.adminId, codeHash: randomBytes(32), expiresAt: later() });
  await owner.db
    .insert(pairingCodes)
    .values({ organizationId: o.orgId, userId: o.fieldId, codeHash: randomBytes(32), expiresAt: later(), createdBy: o.adminId });
}

beforeAll(async () => {
  A = await seedOrg(owner, "A");
  B = await seedOrg(owner, "B");
  await seedAuthRows(A);
  await seedAuthRows(B);
});

afterAll(async () => {
  await app.close();
  await owner.close();
});

const tables = { users, sessions, loginCodes, pairingCodes } as const;

describe("isolation entre entreprises (RLS)", () => {
  it("dans le contexte A, on ne voit que les utilisateurs et l'entreprise A", async () => {
    const [rows, orgs] = await withOrgContext(app.db, { orgId: A.orgId, role: "ADMIN" }, async (tx) => [
      await tx.select().from(users),
      await tx.select().from(organizations),
    ]);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.organizationId === A.orgId)).toBe(true);
    expect(orgs.map((o) => o.id)).toEqual([A.orgId]);
  });

  it("un utilisateur de B est invisible depuis A, même par son identifiant", async () => {
    const rows = await withOrgContext(app.db, { orgId: A.orgId, role: "ADMIN" }, (tx) => tx.select().from(users).where(eq(users.id, B.adminId)));
    expect(rows).toEqual([]);
  });

  for (const [name, table] of Object.entries(tables)) {
    it(`${name} : lecture limitée à A`, async () => {
      const rows = await withOrgContext(app.db, { orgId: A.orgId, role: "ADMIN" }, (tx) => tx.select().from(table));
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((r) => r.organizationId === A.orgId)).toBe(true);
    });

    it(`${name} : modification et suppression des lignes de B sans effet`, async () => {
      const sqlName = table === users ? "users" : table === sessions ? "sessions" : table === loginCodes ? "login_codes" : "pairing_codes";
      const before = await countAs(owner, sqlName, `organization_id = '${B.orgId}'`);
      await withOrgContext(app.db, { orgId: A.orgId, role: "ADMIN" }, async (tx) => {
        const updated = await tx.update(table).set({ createdAt: new Date(0) }).where(eq(table.organizationId, B.orgId)).returning();
        expect(updated).toEqual([]);
        const deleted = await tx.delete(table).where(eq(table.organizationId, B.orgId)).returning();
        expect(deleted).toEqual([]);
      });
      expect(await countAs(owner, sqlName, `organization_id = '${B.orgId}'`)).toBe(before);
      expect(await countAs(owner, sqlName, `organization_id = '${B.orgId}' and created_at = to_timestamp(0)`)).toBe(0);
    });
  }

  it("insérer une ligne pour B depuis le contexte A est refusé", async () => {
    await expect(
      withOrgContext(app.db, { orgId: A.orgId, role: "ADMIN" }, (tx) =>
        tx.insert(users).values({ organizationId: B.orgId, displayName: "Intrus", role: "FIELD" }),
      ),
    ).rejects.toThrow();
    await expect(
      withOrgContext(app.db, { orgId: A.orgId, role: "ADMIN" }, (tx) =>
        tx.insert(sessions).values({ organizationId: B.orgId, userId: B.adminId, tokenHash: randomBytes(32), expiresAt: later() }),
      ),
    ).rejects.toThrow();
  });

  it("une ligne de A ne peut pas viser un utilisateur de B (clés étrangères composées)", async () => {
    // Même avec la connexion propriétaire (qui ignore la RLS en dev), la base refuse le mélange.
    await expect(
      owner.db.insert(sessions).values({ organizationId: A.orgId, userId: B.adminId, tokenHash: randomBytes(32), expiresAt: later() }),
    ).rejects.toThrow();
    await expect(
      owner.db
        .insert(pairingCodes)
        .values({ organizationId: A.orgId, userId: A.fieldId, codeHash: randomBytes(32), expiresAt: later(), createdBy: B.adminId }),
    ).rejects.toThrow();
    await expect(
      withOrgContext(app.db, { orgId: A.orgId, role: "ADMIN" }, (tx) =>
        tx.insert(loginCodes).values({ organizationId: A.orgId, userId: B.adminId, codeHash: randomBytes(32), expiresAt: later() }),
      ),
    ).rejects.toThrow();
  });

  it("un email non normalisé est refusé par la base", async () => {
    await expect(
      owner.db.insert(users).values({ organizationId: A.orgId, email: " Paul@Exemple.fr", displayName: "P", role: "FIELD" }),
    ).rejects.toThrow();
  });

  it("déplacer une ligne de A vers B est refusé", async () => {
    await expect(
      withOrgContext(app.db, { orgId: A.orgId, role: "ADMIN" }, (tx) => tx.update(users).set({ organizationId: B.orgId }).where(eq(users.id, A.fieldId))),
    ).rejects.toThrow();
  });

  it("sans contexte d'entreprise : rien n'est visible et toute écriture est refusée", async () => {
    expect(await app.db.select().from(users)).toEqual([]);
    expect(await app.db.select().from(organizations)).toEqual([]);
    await expect(app.db.insert(users).values({ organizationId: A.orgId, displayName: "X", role: "FIELD" })).rejects.toThrow();
  });

  it("refuse un identifiant d'entreprise qui n'est pas un UUID, sans requête", async () => {
    await expect(withOrgContext(app.db, { orgId: "pas-un-uuid", role: "ADMIN" }, async () => 1)).rejects.toThrow(/invalide/);
    await expect(withOrgContext(app.db, { orgId: "' or 1=1 --", role: "ADMIN" }, async () => 1)).rejects.toThrow(/invalide/);
  });

  it("le contexte ne survit pas à la transaction, même après une erreur", async () => {
    await withOrgContext(app.db, { orgId: A.orgId, role: "ADMIN" }, (tx) => tx.select().from(users));
    expect(await app.db.select().from(users)).toEqual([]);
    await expect(
      withOrgContext(app.db, { orgId: A.orgId, role: "ADMIN" }, async () => {
        throw new Error("boum");
      }),
    ).rejects.toThrow("boum");
    const leaked = await app.db.execute<{ v: string | null }>(sql`select current_setting('app.org_id', true) as v`);
    expect(leaked[0]?.v ?? "").toBe("");
  });
});
