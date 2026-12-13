import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { countActiveFieldUsers, listAiUsageSince, recordAiUsage, type AiUsageInput } from "./ai-usage.js";
import { withOrgContext, type OrgContext } from "./org-context.js";
import { aiUsage, users } from "./schema/index.js";
import { appDb, ownerDb, seedOrg, type SeededOrg } from "./test-helpers.js";

const owner = ownerDb();
const app = appDb();
let A: SeededOrg;
let B: SeededOrg;

const asAdmin = (o: SeededOrg): OrgContext => ({ orgId: o.orgId, userId: o.adminId, role: "ADMIN" });
const asField = (o: SeededOrg): OrgContext => ({ orgId: o.orgId, userId: o.fieldId, role: "FIELD" });
const asSystem = (o: SeededOrg): OrgContext => ({ orgId: o.orgId, role: "SYSTEM" });
const row = (o: SeededOrg, over: Partial<AiUsageInput> = {}): AiUsageInput => ({
  orgId: o.orgId,
  provider: "MISTRAL",
  model: "mistral-small-test",
  task: "test",
  inputTokens: 1000,
  outputTokens: 200,
  audioSeconds: 0,
  priceVersion: "2026-12-13",
  ...over,
});
const SINCE = new Date("2000-01-01T00:00:00Z");

beforeAll(async () => {
  A = await seedOrg(owner, "A");
  B = await seedOrg(owner, "B");
});
afterAll(async () => {
  await app.close();
  await owner.close();
});

describe("ai_usage : cloisonnement et rôles", () => {
  it("SYSTEM écrit, ADMIN lit", async () => {
    await withOrgContext(app.db, asSystem(A), (tx) => recordAiUsage(tx, row(A)));
    const rows = await withOrgContext(app.db, asAdmin(A), (tx) => listAiUsageSince(tx, SINCE));
    expect(rows.length).toBeGreaterThanOrEqual(1);
    expect(rows.every((r) => r.organizationId === A.orgId)).toBe(true);
  });

  it("FIELD ne lit rien et ne peut pas écrire", async () => {
    const rows = await withOrgContext(app.db, asField(A), (tx) => listAiUsageSince(tx, SINCE));
    expect(rows).toEqual([]);
    await expect(withOrgContext(app.db, asField(A), (tx) => recordAiUsage(tx, row(A)))).rejects.toThrow();
  });

  it("ADMIN ne peut pas écrire", async () => {
    await expect(withOrgContext(app.db, asAdmin(A), (tx) => recordAiUsage(tx, row(A)))).rejects.toThrow();
  });

  it("orgA ne lit ni n'écrit orgB", async () => {
    await withOrgContext(app.db, asSystem(B), (tx) => recordAiUsage(tx, row(B, { task: "chez-b" })));
    const rowsA = await withOrgContext(app.db, asAdmin(A), (tx) => listAiUsageSince(tx, SINCE));
    expect(rowsA.some((r) => r.organizationId === B.orgId)).toBe(false);
    await expect(withOrgContext(app.db, asSystem(A), (tx) => recordAiUsage(tx, row(B)))).rejects.toThrow();
  });

  it("aucune modification ni suppression, même propriétaire", async () => {
    await withOrgContext(app.db, asSystem(A), (tx) => recordAiUsage(tx, row(A)));
    await expect(owner.db.update(aiUsage).set({ inputTokens: 0 }).where(eq(aiUsage.organizationId, A.orgId))).rejects.toThrow();
    await expect(owner.db.delete(aiUsage).where(eq(aiUsage.organizationId, A.orgId))).rejects.toThrow();
    await expect(owner.db.execute(sql`truncate ai_usage`)).rejects.toThrow();
    await expect(withOrgContext(app.db, asSystem(A), (tx) => tx.update(aiUsage).set({ inputTokens: 0 }))).rejects.toThrow();
  });

  it("valeurs négatives refusées", async () => {
    await expect(withOrgContext(app.db, asSystem(A), (tx) => recordAiUsage(tx, row(A, { inputTokens: -1 })))).rejects.toThrow();
    await expect(withOrgContext(app.db, asSystem(A), (tx) => recordAiUsage(tx, row(A, { audioSeconds: -5 })))).rejects.toThrow();
    await expect(withOrgContext(app.db, asSystem(A), (tx) => recordAiUsage(tx, row(A, { pages: -1 })))).rejects.toThrow();
  });

  it("pages : enregistrées et relues, 0 par défaut, invisibles pour une autre entreprise", async () => {
    await withOrgContext(app.db, asSystem(A), (tx) => recordAiUsage(tx, row(A, { model: "mistral-ocr-4-1", task: "pages-a", pages: 3, inputTokens: 0, outputTokens: 0 })));
    const rowsA = await withOrgContext(app.db, asAdmin(A), (tx) => listAiUsageSince(tx, SINCE));
    expect(rowsA.find((r) => r.task === "pages-a")?.pages).toBe(3);
    expect(rowsA.filter((r) => r.task === "test").every((r) => r.pages === 0)).toBe(true);
    const rowsB = await withOrgContext(app.db, asAdmin(B), (tx) => listAiUsageSince(tx, SINCE));
    expect(rowsB.some((r) => r.task === "pages-a")).toBe(false);
    await expect(owner.db.update(aiUsage).set({ pages: 0 }).where(eq(aiUsage.task, "pages-a"))).rejects.toThrow();
  });
});

describe("countActiveFieldUsers", () => {
  it("ne compte ni ADMIN ni salarié désactivé", async () => {
    const C = await seedOrg(owner, "C");
    await owner.db.insert(users).values([
      { organizationId: C.orgId, displayName: "Salarié 2", role: "FIELD" },
      { organizationId: C.orgId, displayName: "Parti", role: "FIELD", status: "DISABLED", disabledAt: new Date() },
    ]);
    expect(await withOrgContext(app.db, asSystem(C), (tx) => countActiveFieldUsers(tx))).toBe(2);
  });
});
