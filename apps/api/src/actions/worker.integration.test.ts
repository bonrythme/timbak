import { randomUUID } from "node:crypto";
import { approvePendingAction, createPendingAction, payloadSha256, pendingActions, withOrgContext } from "@timbak/db";
import { appDb, ownerDb, seedOrg } from "@timbak/db/testing";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { createFakeSender } from "../providers/email.js";
import { createBullScheduler } from "./bull-scheduler.js";
import { startActionWorker } from "./worker-runtime.js";

const REDIS_URL = process.env["REDIS_URL"] ?? "redis://localhost:6379";
const owner = ownerDb();
const app = appDb();
afterAll(async () => {
  await app.close();
  await owner.close();
});

describe("worker réel (Redis + PostgreSQL)", () => {
  it("rien avant 5 s, un seul email ensuite", async () => {
    const A = await seedOrg(owner, "W");
    const email = { to: "client@exemple.invalid", subject: "Essai", text: "Bonjour" };
    const sender = createFakeSender();
    const scheduler = createBullScheduler(REDIS_URL);
    const worker = startActionWorker({ db: app.db, email: sender, redisUrl: REDIS_URL, scheduler, sweepEveryMs: 0 });
    try {
      const { id } = await withOrgContext(app.db, { orgId: A.orgId, role: "SYSTEM" }, (tx) => createPendingAction(tx, { orgId: A.orgId, kind: "EMAIL", payload: email, source: "test" }));
      const approvalId = randomUUID();
      await withOrgContext(app.db, { orgId: A.orgId, userId: A.adminId, role: "ADMIN" }, async (tx) => {
        await approvePendingAction(tx, { id, userId: A.adminId, payloadSha256: payloadSha256("EMAIL", email), now: new Date(), approvalId });
        await scheduler.schedule({ orgId: A.orgId, actionId: id, approvalId }, 5000);
      });
      await new Promise((r) => setTimeout(r, 4500));
      expect(sender.sentEmails).toHaveLength(0);
      for (let i = 0; i < 50 && sender.sentEmails.length === 0; i++) await new Promise((r) => setTimeout(r, 100));
      expect(sender.sentEmails).toHaveLength(1);
      for (let i = 0; i < 20; i++) {
        const [row] = await owner.db.select().from(pendingActions).where(eq(pendingActions.id, id));
        if (row!.status === "DONE") break;
        await new Promise((r) => setTimeout(r, 100));
      }
      const [row] = await owner.db.select().from(pendingActions).where(eq(pendingActions.id, id));
      expect(row!.status).toBe("DONE");
    } finally {
      await worker.close();
      await scheduler.close();
    }
  }, 20_000);
});
