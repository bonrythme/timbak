import { randomUUID } from "node:crypto";
import { approvePendingAction, cancelPendingAction, createPendingAction, payloadSha256, pendingActions, withOrgContext } from "@timbak/db";
import { appDb, ownerDb, seedOrg, type SeededOrg } from "@timbak/db/testing";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFakeSender, type EmailSender } from "../providers/email.js";
import { processActionJob, runSweep } from "./process-job.js";
import { createMemoryScheduler, type ActionJob } from "./scheduler.js";

const owner = ownerDb();
const app = appDb();
let A: SeededOrg;
const email = { to: "client@exemple.invalid", subject: "Votre devis", text: "Bonjour" };
const T0 = new Date("2026-12-13T10:00:00.000Z");
const plus = (ms: number) => new Date(T0.getTime() + ms);

async function createApproved(at = T0): Promise<ActionJob> {
  const { id } = await withOrgContext(app.db, { orgId: A.orgId, role: "SYSTEM" }, (tx) => createPendingAction(tx, { orgId: A.orgId, kind: "EMAIL", payload: email, source: "test" }));
  return approve(id, at);
}
async function approve(id: string, at: Date): Promise<ActionJob> {
  const approvalId = randomUUID();
  const res = await withOrgContext(app.db, { orgId: A.orgId, userId: A.adminId, role: "ADMIN" }, (tx) =>
    approvePendingAction(tx, { id, userId: A.adminId, payloadSha256: payloadSha256("EMAIL", email), now: at, approvalId }),
  );
  expect(res.ok).toBe(true);
  return { orgId: A.orgId, actionId: id, approvalId };
}
async function rowOf(id: string) {
  const [row] = await owner.db.select().from(pendingActions).where(eq(pendingActions.id, id));
  return row!;
}
const deps = (sender: EmailSender, now: Date) => ({ db: app.db, email: sender, now: () => now });

beforeAll(async () => {
  A = await seedOrg(owner, "A");
});
afterAll(async () => {
  await app.close();
  await owner.close();
});

describe("worker : traitement d'un réveil", () => {
  it("validée, délai écoulé → envoyée une fois, DONE ; nom de l'entreprise et réponse au dirigeant", async () => {
    const job = await createApproved();
    const sender = createFakeSender();
    expect(await processActionJob(deps(sender, plus(5000)), job)).toBe("DONE");
    expect(sender.sentEmails).toHaveLength(1);
    expect(sender.sentEmails[0]).toMatchObject({ ...email, fromName: "Entreprise A" });
    expect(sender.sentEmails[0]!.replyTo).toMatch(/^dirigeant-a-.*@exemple\.fr$/);
    expect((await rowOf(job.actionId)).status).toBe("DONE");
  });

  it("avant l'heure prévue → à repousser, rien d'envoyé", async () => {
    const job = await createApproved();
    const sender = createFakeSender();
    expect(await processActionJob(deps(sender, plus(4000)), job)).toEqual({ retryAt: plus(5000) });
    expect(sender.sentEmails).toHaveLength(0);
    expect((await rowOf(job.actionId)).status).toBe("APPROVED");
  });

  it("annulée avant le réveil → ignorée, rien d'envoyé", async () => {
    const job = await createApproved();
    await withOrgContext(app.db, { orgId: A.orgId, userId: A.adminId, role: "ADMIN" }, (tx) => cancelPendingAction(tx, { id: job.actionId, userId: A.adminId }));
    const sender = createFakeSender();
    expect(await processActionJob(deps(sender, plus(6000)), job)).toBe("SKIPPED");
    expect(sender.sentEmails).toHaveLength(0);
  });

  it("tâche périmée ignorée : annuler puis revalider, l'ancien réveil ne fait rien", async () => {
    const first = await createApproved();
    await withOrgContext(app.db, { orgId: A.orgId, userId: A.adminId, role: "ADMIN" }, (tx) => cancelPendingAction(tx, { id: first.actionId, userId: A.adminId }));
    const second = await approve(first.actionId, plus(3000));
    const sender = createFakeSender();
    expect(await processActionJob(deps(sender, plus(5000)), first)).toBe("SKIPPED");
    expect(await processActionJob(deps(sender, plus(7000)), second)).toEqual({ retryAt: plus(8000) });
    expect(await processActionJob(deps(sender, plus(8000)), second)).toBe("DONE");
    expect(sender.sentEmails).toHaveLength(1);
  });

  it("même réveil joué deux fois → un seul email", async () => {
    const job = await createApproved();
    const sender = createFakeSender();
    const results = await Promise.all([processActionJob(deps(sender, plus(5000)), job), processActionJob(deps(sender, plus(5000)), job)]);
    expect(results.sort()).toEqual(["DONE", "SKIPPED"]);
    expect(sender.sentEmails).toHaveLength(1);
  });

  it("refus du service d'envoi → FAILED/REFUSE, aucun nouvel essai", async () => {
    const job = await createApproved();
    const sender = { ...createFakeSender(), sendEmail: async () => ({ ok: false as const, outcome: "REFUSE" as const }) };
    expect(await processActionJob(deps(sender, plus(5000)), job)).toBe("FAILED");
    const row = await rowOf(job.actionId);
    expect([row.status, row.outcome]).toEqual(["FAILED", "REFUSE"]);
    expect(await processActionJob(deps(createFakeSender(), plus(9000)), job)).toBe("SKIPPED");
  });

  it("réponse incertaine du service d'envoi → FAILED/INCERTAIN, jamais renvoyé", async () => {
    const job = await createApproved();
    const sender = { ...createFakeSender(), sendEmail: async () => ({ ok: false as const, outcome: "INCERTAIN" as const }) };
    expect(await processActionJob(deps(sender, plus(5000)), job)).toBe("FAILED");
    const row = await rowOf(job.actionId);
    expect([row.status, row.outcome]).toEqual(["FAILED", "INCERTAIN"]);
    expect(await processActionJob(deps(createFakeSender(), plus(9000)), job)).toBe("SKIPPED");
  });

  it("plantage pendant l'envoi → après le filet : FAILED/INCERTAIN, jamais renvoyé", async () => {
    const job = await createApproved();
    const sender = { ...createFakeSender(), sendEmail: async () => Promise.reject(new Error("processus arrêté")) };
    await expect(processActionJob(deps(sender, plus(5000)), job)).rejects.toThrow();
    expect((await rowOf(job.actionId)).status).toBe("EXECUTING");
    const scheduler = createMemoryScheduler();
    await runSweep({ db: app.db, scheduler, now: () => plus(5000 + 600_001) });
    const row = await rowOf(job.actionId);
    expect([row.status, row.outcome]).toEqual(["FAILED", "INCERTAIN"]);
    const again = createFakeSender();
    expect(await processActionJob(deps(again, plus(700_000)), job)).toBe("SKIPPED");
    expect(again.sentEmails).toHaveLength(0);
  });

  it("le filet replanifie une action validée dont le réveil s'est perdu", async () => {
    const job = await createApproved(plus(-120_000));
    const scheduler = createMemoryScheduler();
    await runSweep({ db: app.db, scheduler, now: () => T0 });
    expect(scheduler.jobs.get(job.approvalId)).toEqual({ job, delayMs: 0 });
  });
});
