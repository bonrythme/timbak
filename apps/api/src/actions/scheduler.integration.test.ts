import { randomUUID } from "node:crypto";
import { Queue } from "bullmq";
import { afterAll, describe, expect, it } from "vitest";
import { createBullScheduler } from "./bull-scheduler.js";
import { QUEUE_NAME } from "./scheduler.js";

const REDIS_URL = process.env["REDIS_URL"] ?? "redis://localhost:6379";
const scheduler = createBullScheduler(REDIS_URL);
const inspect = new Queue(QUEUE_NAME, { connection: { url: REDIS_URL } });

afterAll(async () => {
  await scheduler.close();
  await inspect.close();
});

describe("file BullMQ des actions validées", () => {
  it("crée une tâche différée d'id approvalId, avec seulement { orgId, actionId, approvalId }", async () => {
    const job = { orgId: randomUUID(), actionId: randomUUID(), approvalId: randomUUID() };
    await scheduler.schedule(job, 5000);
    const found = await inspect.getJob(job.approvalId);
    expect(found).toBeDefined();
    expect(Object.keys(found!.data).sort()).toEqual(["actionId", "approvalId", "orgId"]);
    expect(found!.opts.delay).toBe(5000);
    expect(found!.opts.attempts).toBe(1);
    expect(await found!.getState()).toBe("delayed");
    await scheduler.schedule(job, 5000);
    const delayed = await inspect.getDelayed();
    expect(delayed.filter((j) => j.id === job.approvalId)).toHaveLength(1);
    await scheduler.unschedule(job.approvalId);
    expect(await inspect.getJob(job.approvalId)).toBeUndefined();
  });

  it("Redis injoignable : l'ajout échoue vite (moins de 2 s)", async () => {
    const down = createBullScheduler("redis://127.0.0.1:1");
    const start = Date.now();
    await expect(down.schedule({ orgId: "o", actionId: "a", approvalId: randomUUID() }, 5000)).rejects.toThrow();
    expect(Date.now() - start).toBeLessThan(2000);
    await down.close();
  });
});
