import { createHash, randomUUID } from "node:crypto";
import { approvePendingAction, auditLogs, cancelPendingAction, createPendingAction, payloadSha256, pendingActions, prepareReminders, recordPayment, setRemindersStopped, withOrgContext } from "@timbak/db";
import { appDb, markInvoiceEmailed, ownerDb, seedIssuedInvoice, seedOrg, seedQuoteReadyOrg, seedSignedQuote, type SeededOrg } from "@timbak/db/testing";
import { and, eq } from "drizzle-orm";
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

describe("worker : envoi d'un devis signé (T2.2 étape 2)", () => {
  async function approvedQuoteEmail(o: SeededOrg, mutate?: (p: Record<string, unknown>) => void) {
    const q = await seedSignedQuote(app, o, { clientEmail: "client@exemple.invalid" });
    const payload: Record<string, unknown> = { quoteId: q.quoteId, quoteNumber: q.number, pdfSha256: q.sha256, totalTtcCents: 22_680, to: "client@exemple.invalid", subject: `Devis ${q.number}`, text: "Bonjour" };
    mutate?.(payload);
    const { id } = await withOrgContext(app.db, { orgId: o.orgId, userId: o.adminId, role: "ADMIN" }, (tx) => createPendingAction(tx, { orgId: o.orgId, kind: "QUOTE_EMAIL", payload, source: "dirigeant" }));
    const approvalId = randomUUID();
    const res = await withOrgContext(app.db, { orgId: o.orgId, userId: o.adminId, role: "ADMIN" }, (tx) =>
      approvePendingAction(tx, { id, userId: o.adminId, payloadSha256: payloadSha256("QUOTE_EMAIL", payload), now: T0, approvalId }),
    );
    expect(res.ok).toBe(true);
    return { job: { orgId: o.orgId, actionId: id, approvalId }, q };
  }
  const audits = (quoteId: string) => owner.db.select().from(auditLogs).where(and(eq(auditLogs.entityId, quoteId), eq(auditLogs.action, "QUOTE_EMAILED")));

  it("envoie le PDF signé en pièce jointe, DONE, et inscrit l'envoi au journal (validé par le dirigeant, empreinte)", async () => {
    const Q = await seedQuoteReadyOrg(owner, "QE1");
    const { job, q } = await approvedQuoteEmail(Q);
    const sender = createFakeSender();
    expect(await processActionJob(deps(sender, plus(5000)), job)).toBe("DONE");
    expect(sender.sentEmails).toHaveLength(1);
    const att = sender.sentEmails[0]!.attachments!;
    expect(att[0]!.name).toBe(`Devis-${q.number}.pdf`);
    expect(createHash("sha256").update(att[0]!.content).digest("hex")).toBe(q.sha256);
    const rows = await audits(q.quoteId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ userId: Q.adminId, sha256: q.sha256, organizationId: Q.orgId });
  });

  it("échec du service d'envoi → FAILED, rien au journal", async () => {
    const Q = await seedQuoteReadyOrg(owner, "QE2");
    const { job, q } = await approvedQuoteEmail(Q);
    const sender: EmailSender = { ...createFakeSender(), sendEmail: async () => ({ ok: false, outcome: "REFUSE" }) };
    expect(await processActionJob(deps(sender, plus(5000)), job)).toBe("FAILED");
    expect(await audits(q.quoteId)).toHaveLength(0);
  });

  it("empreinte validée qui n'est plus celle du PDF en base → rien ne part, FAILED (ERREUR)", async () => {
    const Q = await seedQuoteReadyOrg(owner, "QE3");
    const { job } = await approvedQuoteEmail(Q, (p) => (p["pdfSha256"] = "c".repeat(64)));
    const sender = createFakeSender();
    expect(await processActionJob(deps(sender, plus(5000)), job)).toBe("FAILED");
    expect(sender.sentEmails).toHaveLength(0);
    expect((await rowOf(job.actionId)).outcome).toBe("ERREUR");
  });

  it("devis d'une autre entreprise cité dans l'action → introuvable sous RLS, rien ne part", async () => {
    const Q = await seedQuoteReadyOrg(owner, "QE4");
    const other = await seedQuoteReadyOrg(owner, "QE5");
    const foreign = await seedSignedQuote(app, other, {});
    const { job } = await approvedQuoteEmail(Q, (p) => {
      p["quoteId"] = foreign.quoteId;
      p["quoteNumber"] = foreign.number;
      p["pdfSha256"] = foreign.sha256;
    });
    const sender = createFakeSender();
    expect(await processActionJob(deps(sender, plus(5000)), job)).toBe("FAILED");
    expect(sender.sentEmails).toHaveLength(0);
  });
});

describe("relance d'impayé : garde juste avant l'envoi (T2.5)", () => {
  const NOW = new Date("2027-01-18T09:00:00Z");
  /** Facture échue le 15/01, transmise, relance préparée puis validée par le dirigeant ; réveil 5 s plus tard. */
  async function approvedReminder(label: string) {
    const o = await seedQuoteReadyOrg(owner, label);
    const i = await seedIssuedInvoice(app, o, { issuedOn: "2027-01-01", dueOn: "2027-01-15" });
    await markInvoiceEmailed(app, o, i.invoiceId, i.number);
    await withOrgContext(app.db, { orgId: o.orgId, role: "SYSTEM" }, (tx) => prepareReminders(tx, "2027-01-18"));
    const [a] = await owner.db.select().from(pendingActions).where(and(eq(pendingActions.organizationId, o.orgId), eq(pendingActions.kind, "INVOICE_REMINDER")));
    const approvalId = randomUUID();
    await withOrgContext(app.db, { orgId: o.orgId, userId: o.adminId, role: "ADMIN" }, (tx) => approvePendingAction(tx, { id: a!.id, userId: o.adminId, payloadSha256: a!.payloadSha256, now: NOW, approvalId }));
    return { o, i, action: a!, job: { orgId: o.orgId, actionId: a!.id, approvalId } };
  }
  const run = (job: ActionJob, sender: EmailSender) => processActionJob({ db: app.db, email: sender, now: () => new Date(NOW.getTime() + 5000) }, job);
  const reminded = (invoiceId: string) => owner.db.select().from(auditLogs).where(and(eq(auditLogs.entityId, invoiceId), eq(auditLogs.action, "INVOICE_REMINDED")));

  it("facture inchangée → partie une fois, texte et facture jointe exacts, « relance envoyée » au journal", async () => {
    const { o, i, action, job } = await approvedReminder("RemOk");
    const sender = createFakeSender();
    expect(await run(job, sender)).toBe("DONE");
    expect(sender.sentEmails).toHaveLength(1);
    const p = action.payload as { subject: string; text: string; to: string; pdfSha256: string };
    expect(sender.sentEmails[0]).toMatchObject({ to: p.to, subject: p.subject, text: p.text });
    expect(sender.sentEmails[0]!.attachments![0]!.name).toBe(`Facture-${i.number}.pdf`);
    const rows = await reminded(i.invoiceId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ userId: o.adminId, sha256: p.pdfSha256, organizationId: o.orgId, entityType: "INVOICE" });
  });

  it("paiement partiel pendant les 5 s → rien ne part ; l'étape revient au passage suivant avec le nouveau montant", async () => {
    const { o, i, job } = await approvedReminder("RemPay");
    await withOrgContext(app.db, { orgId: o.orgId, userId: o.adminId, role: "ADMIN" }, (tx) => recordPayment(tx, i.invoiceId, { paidOn: "2027-01-18", method: "VIREMENT", amountCents: 3000 }, o.adminId));
    const sender = createFakeSender();
    expect(await run(job, sender)).toBe("FAILED");
    expect(sender.sentEmails).toHaveLength(0);
    expect((await rowOf(job.actionId)).outcome).toBe("ERREUR");
    expect(await reminded(i.invoiceId)).toHaveLength(0);
    expect(await withOrgContext(app.db, { orgId: o.orgId, role: "SYSTEM" }, (tx) => prepareReminders(tx, "2027-01-18"))).toMatchObject({ prepared: 1 });
    const [again] = await owner.db
      .select()
      .from(pendingActions)
      .where(and(eq(pendingActions.organizationId, o.orgId), eq(pendingActions.kind, "INVOICE_REMINDER"), eq(pendingActions.status, "PENDING_APPROVAL")));
    expect((again!.payload as { balanceCents: number }).balanceCents).toBe(7800);
  });

  it("relances arrêtées pendant les 5 s → rien ne part", async () => {
    const { o, i, job } = await approvedReminder("RemStop");
    await withOrgContext(app.db, { orgId: o.orgId, userId: o.adminId, role: "ADMIN" }, (tx) => setRemindersStopped(tx, i.invoiceId, true, o.adminId));
    const sender = createFakeSender();
    expect(await run(job, sender)).toBe("FAILED");
    expect(sender.sentEmails).toHaveLength(0);
  });
});
