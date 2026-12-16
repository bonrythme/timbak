import { appDb } from "@timbak/db/testing";
import { Queue } from "bullmq";
import { afterAll, describe, expect, it } from "vitest";
import { redisConnection } from "../actions/bull-scheduler.js";
import { createFakeSender } from "../providers/email.js";
import { CONSERVATION_QUEUE, startConservationWorker } from "./bull-conservation.js";

/* T4.3 1b (ADR-048) — file « conservation » : une seule planification, 03:45 heure de Paris, même après redémarrage. */
const app = appDb();
const REDIS = process.env["REDIS_URL"] ?? "redis://localhost:6379";
afterAll(async () => {
  await app.close();
});

describe("file « conservation »", () => {
  it("planifiée une seule fois à 03:45 (Europe/Paris)", async () => {
    const w1 = await startConservationWorker({ db: app.db, redisUrl: REDIS, email: createFakeSender() });
    const w2 = await startConservationWorker({ db: app.db, redisUrl: REDIS, email: createFakeSender() });
    const conn = redisConnection(REDIS, "queue");
    const q = new Queue(CONSERVATION_QUEUE, { connection: conn });
    const s = await q.getJobSchedulers();
    expect(s.map((x) => ({ key: x.key, pattern: x.pattern, tz: x.tz }))).toEqual([{ key: "conservation-nuit", pattern: "45 3 * * *", tz: "Europe/Paris" }]);
    await q.close();
    conn.disconnect();
    await w1.close();
    await w2.close();
  });
});
