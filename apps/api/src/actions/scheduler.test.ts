import { describe, expect, it } from "vitest";
import { createMemoryScheduler } from "./scheduler.js";

const job = { orgId: "o", actionId: "a", approvalId: "p1" };

describe("planificateur en mémoire (tests)", () => {
  it("planifie puis retire une tâche par son identifiant de validation", async () => {
    const s = createMemoryScheduler();
    await s.schedule(job, 5000);
    expect(s.jobs.get("p1")).toEqual({ job, delayMs: 5000 });
    await s.unschedule("p1");
    expect(s.jobs.size).toBe(0);
  });
  it("failNext fait échouer le prochain envoi à la file", async () => {
    const s = createMemoryScheduler();
    s.failNext();
    await expect(s.schedule(job, 5000)).rejects.toThrow();
    await s.schedule(job, 5000);
    expect(s.jobs.size).toBe(1);
  });
});
