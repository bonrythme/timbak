import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withOrgContext, type OrgContext } from "./org-context.js";
import {
  adjustPendingAction,
  approvePendingAction,
  cancelPendingAction,
  claimPendingAction,
  createPendingAction,
  finishPendingAction,
  getPendingAction,
  listPendingActions,
  payloadSha256,
  rejectPendingAction,
  sweepPendingActions,
} from "./pending-actions.js";
import { pendingActionEvents, pendingActions } from "./schema/index.js";
import { appDb, ownerDb, seedOrg, type SeededOrg } from "./test-helpers.js";

const owner = ownerDb();
const app = appDb();
let A: SeededOrg;
let B: SeededOrg;

const email = { to: "client@exemple.invalid", subject: "Votre devis", text: "Bonjour,\nVoici le devis." };
const asAdmin = (o: SeededOrg): OrgContext => ({ orgId: o.orgId, userId: o.adminId, role: "ADMIN" });
const asSystem = (o: SeededOrg): OrgContext => ({ orgId: o.orgId, role: "SYSTEM" });
const T0 = new Date("2026-12-13T10:00:00.000Z");
const plus = (ms: number, base = T0) => new Date(base.getTime() + ms);

async function create(o: SeededOrg = A): Promise<string> {
  const { id } = await withOrgContext(app.db, asSystem(o), (tx) => createPendingAction(tx, { orgId: o.orgId, kind: "EMAIL", payload: email, source: "test" }));
  return id;
}
async function approve(id: string, now = T0, sha = payloadSha256("EMAIL", email)) {
  return withOrgContext(app.db, asAdmin(A), (tx) => approvePendingAction(tx, { id, userId: A.adminId, payloadSha256: sha, now, approvalId: randomUUID() }));
}
async function events(id: string): Promise<string[]> {
  const rows = await owner.db.select().from(pendingActionEvents).where(eq(pendingActionEvents.actionId, id)).orderBy(pendingActionEvents.at, sql`ctid`);
  return rows.map((r) => r.event);
}
async function statusOf(id: string) {
  const [row] = await owner.db.select().from(pendingActions).where(eq(pendingActions.id, id));
  return row!;
}

beforeAll(async () => {
  A = await seedOrg(owner, "A");
  B = await seedOrg(owner, "B");
});

afterAll(async () => {
  await app.close();
  await owner.close();
});

describe("créer et lister", () => {
  it("crée une action au contenu validé, avec son empreinte et l'événement CREATED", async () => {
    const id = await create();
    const row = await statusOf(id);
    expect(row.status).toBe("PENDING_APPROVAL");
    expect(row.payloadSha256).toBe(payloadSha256("EMAIL", email));
    expect(payloadSha256("EMAIL", email)).toMatch(/^[0-9a-f]{64}$/);
    expect(await events(id)).toEqual(["CREATED"]);
  });

  it("refuse un contenu invalide", async () => {
    await expect(
      withOrgContext(app.db, asSystem(A), (tx) => createPendingAction(tx, { orgId: A.orgId, kind: "EMAIL", payload: { to: "x" }, source: "test" })),
    ).rejects.toThrow();
  });

  it("liste « à valider » et « pas parties » de l'entreprise seulement", async () => {
    const id = await create();
    const otherOrg = await create(B);
    const list = await withOrgContext(app.db, asAdmin(A), (tx) => listPendingActions(tx, T0));
    expect(list.toApprove.map((r) => r.id)).toContain(id);
    expect(list.toApprove.map((r) => r.id)).not.toContain(otherOrg);
    expect(await withOrgContext(app.db, asAdmin(B), (tx) => getPendingAction(tx, id))).toBeNull();
  });
});

describe("valider, annuler, ignorer, ajuster", () => {
  it("approuver avec la bonne empreinte → APPROVED, executeAt = now + 5000 ms", async () => {
    const id = await create();
    const res = await approve(id);
    expect(res).toEqual({ ok: true, executeAt: plus(5000) });
    const row = await statusOf(id);
    expect(row.status).toBe("APPROVED");
    expect(row.approvedBy).toBe(A.adminId);
    expect(await events(id)).toEqual(["CREATED", "APPROVED"]);
  });

  it("approuver avec une empreinte périmée → CONTENU_MODIFIE, statut inchangé", async () => {
    const id = await create();
    expect(await approve(id, T0, "f".repeat(64))).toEqual({ ok: false, reason: "CONTENU_MODIFIE" });
    expect((await statusOf(id)).status).toBe("PENDING_APPROVAL");
  });

  it("approuver deux fois → DEJA_TRAITEE la 2e ; inconnue → INTROUVABLE", async () => {
    const id = await create();
    await approve(id);
    expect(await approve(id)).toEqual({ ok: false, reason: "DEJA_TRAITEE" });
    expect(await approve(randomUUID())).toEqual({ ok: false, reason: "INTROUVABLE" });
  });

  it("annuler pendant le délai → PENDING_APPROVAL, validation vidée, événement CANCELLED", async () => {
    const id = await create();
    await approve(id);
    const approvalId = (await statusOf(id)).approvalId;
    const res = await withOrgContext(app.db, asAdmin(A), (tx) => cancelPendingAction(tx, { id, userId: A.adminId }));
    expect(res).toEqual({ ok: true, approvalId });
    const row = await statusOf(id);
    expect([row.status, row.approvalId, row.executeAt]).toEqual(["PENDING_APPROVAL", null, null]);
    expect(await events(id)).toEqual(["CREATED", "APPROVED", "CANCELLED"]);
  });

  it("annuler une action pas encore validée → DEJA_TRAITEE ; après réclamation → TROP_TARD", async () => {
    const id = await create();
    expect(await withOrgContext(app.db, asAdmin(A), (tx) => cancelPendingAction(tx, { id, userId: A.adminId }))).toEqual({ ok: false, reason: "DEJA_TRAITEE" });
    await approve(id);
    const approvalId = (await statusOf(id)).approvalId!;
    await withOrgContext(app.db, asSystem(A), (tx) => claimPendingAction(tx, { id, approvalId, now: plus(5000) }));
    expect(await withOrgContext(app.db, asAdmin(A), (tx) => cancelPendingAction(tx, { id, userId: A.adminId }))).toEqual({ ok: false, reason: "TROP_TARD" });
  });

  it("cancel et claim concurrents : toujours exactement un gagnant", async () => {
    for (let i = 0; i < 20; i++) {
      const id = await create();
      await approve(id);
      const approvalId = (await statusOf(id)).approvalId!;
      const [cancelled, claimed] = await Promise.all([
        withOrgContext(app.db, asAdmin(A), (tx) => cancelPendingAction(tx, { id, userId: A.adminId })),
        withOrgContext(app.db, asSystem(A), (tx) => claimPendingAction(tx, { id, approvalId, now: plus(5000) })),
      ]);
      expect(cancelled.ok !== (claimed.claimed !== null)).toBe(true);
      expect((await statusOf(id)).status).toBe(cancelled.ok ? "PENDING_APPROVAL" : "EXECUTING");
    }
  });

  it("claim avant execute_at → rien + heure prévue ; ancien approvalId → rien", async () => {
    const id = await create();
    await approve(id);
    const approvalId = (await statusOf(id)).approvalId!;
    expect(await withOrgContext(app.db, asSystem(A), (tx) => claimPendingAction(tx, { id, approvalId, now: plus(4999) }))).toEqual({ claimed: null, executeAt: plus(5000) });
    expect(await withOrgContext(app.db, asSystem(A), (tx) => claimPendingAction(tx, { id, approvalId: randomUUID(), now: plus(6000) }))).toEqual({ claimed: null });
    const ok = await withOrgContext(app.db, asSystem(A), (tx) => claimPendingAction(tx, { id, approvalId, now: plus(5000) }));
    expect(ok.claimed?.payload).toEqual(email);
    expect(await withOrgContext(app.db, asSystem(A), (tx) => claimPendingAction(tx, { id, approvalId, now: plus(6000) }))).toEqual({ claimed: null });
  });

  it("terminer : DONE, ou FAILED avec un code ; événements dans l'ordre", async () => {
    for (const outcome of [null, "REFUSE"] as const) {
      const id = await create();
      await approve(id);
      const approvalId = (await statusOf(id)).approvalId!;
      await withOrgContext(app.db, asSystem(A), (tx) => claimPendingAction(tx, { id, approvalId, now: plus(5000) }));
      await withOrgContext(app.db, asSystem(A), (tx) => finishPendingAction(tx, { id, outcome }));
      const row = await statusOf(id);
      expect([row.status, row.outcome]).toEqual(outcome === null ? ["DONE", null] : ["FAILED", "REFUSE"]);
      expect(await events(id)).toEqual(["CREATED", "APPROVED", "EXECUTING", outcome === null ? "DONE" : "FAILED"]);
    }
  });

  it("ignorer → REJECTED ; ensuite plus rien n'est possible", async () => {
    const id = await create();
    expect(await withOrgContext(app.db, asAdmin(A), (tx) => rejectPendingAction(tx, { id, userId: A.adminId }))).toEqual({ ok: true });
    expect(await approve(id)).toEqual({ ok: false, reason: "DEJA_TRAITEE" });
    expect(await events(id)).toEqual(["CREATED", "REJECTED"]);
  });

  it("ajuster en PENDING_APPROVAL → nouvelle empreinte, destinataire gardé ; en APPROVED → DEJA_TRAITEE", async () => {
    const id = await create();
    const res = await withOrgContext(app.db, asAdmin(A), (tx) => adjustPendingAction(tx, { id, userId: A.adminId, subject: "Nouvel objet", text: "Nouveau texte" }));
    expect(res.ok).toBe(true);
    const row = await statusOf(id);
    expect(row.payload).toEqual({ to: email.to, subject: "Nouvel objet", text: "Nouveau texte" });
    expect(row.payloadSha256).toBe(payloadSha256("EMAIL", row.payload));
    expect(await approve(id)).toEqual({ ok: false, reason: "CONTENU_MODIFIE" });
    expect(await approve(id, T0, row.payloadSha256)).toMatchObject({ ok: true });
    expect(await withOrgContext(app.db, asAdmin(A), (tx) => adjustPendingAction(tx, { id, userId: A.adminId, subject: "x", text: "y" }))).toEqual({ ok: false, reason: "DEJA_TRAITEE" });
    expect(await events(id)).toEqual(["CREATED", "ADJUSTED", "APPROVED"]);
  });
});

describe("ajuster une relance d'impayé (T2.5, exception à ADR-027)", () => {
  const reminder = {
    invoiceId: randomUUID(),
    invoiceNumber: "F-2027-0012",
    step: 2,
    pdfSha256: "c".repeat(64),
    balanceCents: 48000,
    dueOn: "2027-01-15",
    to: "garage@exemple.invalid",
    toName: "Garage Rivière",
    subject: "Relance — Facture F-2027-0012 — Plomberie",
    text: "Bonjour,\nSauf erreur…",
  };
  const make = (kind: "INVOICE_REMINDER" | "INVOICE_EMAIL", payload: object) =>
    withOrgContext(app.db, asSystem(A), (tx) => createPendingAction(tx, { orgId: A.orgId, kind, payload, source: "relance" }));

  it("objet et texte changent, nouvelle empreinte ; destinataire, montant, facture et étape gardés", async () => {
    const { id } = await make("INVOICE_REMINDER", reminder);
    const res = await withOrgContext(app.db, asAdmin(A), (tx) => adjustPendingAction(tx, { id, userId: A.adminId, subject: "Facture en attente", text: "Bonjour Paul," }));
    expect(res.ok).toBe(true);
    const row = await statusOf(id);
    expect(row.payload).toEqual({ ...reminder, subject: "Facture en attente", text: "Bonjour Paul," });
    expect(row.payloadSha256).toBe(payloadSha256("INVOICE_REMINDER", row.payload));
    expect(await events(id)).toEqual(["CREATED", "ADJUSTED"]);
  });

  it("ajuster l'envoi d'une facture reste refusé", async () => {
    const { invoiceId, invoiceNumber, pdfSha256, to, subject, text } = reminder;
    const { id } = await make("INVOICE_EMAIL", { invoiceId, invoiceNumber, pdfSha256, totalTtcCents: 48000, to, subject, text });
    expect(await withOrgContext(app.db, asAdmin(A), (tx) => adjustPendingAction(tx, { id, userId: A.adminId, subject: "x", text: "y" }))).toEqual({ ok: false, reason: "DEJA_TRAITEE" });
  });

  it("contenu de relance invalide refusé à la création (étape hors 1..3, montant négatif)", async () => {
    await expect(make("INVOICE_REMINDER", { ...reminder, step: 4 })).rejects.toThrow(/contenu invalide/);
    await expect(make("INVOICE_REMINDER", { ...reminder, balanceCents: -1 })).rejects.toThrow(/contenu invalide/);
  });
});

describe("filet de sécurité (toutes entreprises)", () => {
  it("EXECUTING depuis plus de 10 min → FAILED/INCERTAIN ; APPROVED sans réveil depuis plus d'1 min → renvoyée", async () => {
    const stuck = await create();
    await approve(stuck);
    const s = await statusOf(stuck);
    await withOrgContext(app.db, asSystem(A), (tx) => claimPendingAction(tx, { id: stuck, approvalId: s.approvalId!, now: plus(5000) }));

    const lostB = await withOrgContext(app.db, asSystem(B), (tx) => createPendingAction(tx, { orgId: B.orgId, kind: "EMAIL", payload: email, source: "test" }));
    await withOrgContext(app.db, { orgId: B.orgId, userId: B.adminId, role: "ADMIN" }, (tx) =>
      approvePendingAction(tx, { id: lostB.id, userId: B.adminId, payloadSha256: payloadSha256("EMAIL", email), now: T0, approvalId: randomUUID() }),
    );
    const fresh = await create();
    await approve(fresh, plus(600_000));

    // Réclamée à T0 + 5 s : 10 min plus tard (et 1 ms), elle est déclarée « non confirmée ».
    const later = plus(5000 + 600_001);
    const res = await sweepPendingActions(app.db, later);
    expect(res.markedUncertain).toBeGreaterThanOrEqual(1);
    const row = await statusOf(stuck);
    expect([row.status, row.outcome]).toEqual(["FAILED", "INCERTAIN"]);
    expect(await events(stuck)).toEqual(["CREATED", "APPROVED", "EXECUTING", "FAILED"]);
    const lostIds = res.lostWakeups.map((l) => l.actionId);
    expect(lostIds).toContain(lostB.id);
    const lost = res.lostWakeups.find((l) => l.actionId === lostB.id)!;
    expect(lost.orgId).toBe(B.orgId);
    expect(lost.executeAt).toEqual(plus(5000));

    const early = await sweepPendingActions(app.db, plus(5000 + 59_000, plus(600_000)));
    expect(early.lostWakeups.map((l) => l.actionId)).not.toContain(fresh);
  });

  it("l'API ne lit pas les actions sans entreprise déclarée, même après le filet", async () => {
    const rows = await app.db.select().from(pendingActions);
    expect(rows).toHaveLength(0);
  });
});
