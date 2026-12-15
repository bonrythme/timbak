import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { claimOutgoing, ingestOutgoingEvents, keepOutgoingFile, queueOutgoing, settleOutgoing } from "./einvoice-outgoing.js";
import { issueCreditNote } from "./invoices.js";
import { cancelPayment, recordPayment } from "./invoice-payments.js";
import { withOrgContext, type OrgContext, type Tx } from "./org-context.js";
import { approvePendingAction, claimPendingAction, createPendingAction, finishPendingAction, payloadSha256, rejectPendingAction } from "./pending-actions.js";
import { consumedSteps, prepareReminders, reminderCandidates, reminderHistory, setRemindersStopped, withdrawStaleReminders } from "./reminders.js";
import { clients, companyMemory, pendingActionEvents, pendingActions } from "./schema/index.js";
import { appDb, ownerDb, seedIssuedInvoice, seedQuoteReadyOrg, type SeededOrg } from "./test-helpers.js";

/*
 * T2.5 (ADR-035) — préparation des relances : étape due et consommée, facture déjà transmise, remplacement,
 * mise à l'écart d'office (sans utilisateur, ajustement 1), REFUSE puis email changé (ajustement 2), sélection
 * unique pour la carte « attend l'email » (ajustement 3), arrêt / reprise, passages simultanés, isolation.
 */
const owner = ownerDb();
const app = appDb();
afterAll(async () => {
  await owner.close();
  await app.close();
});

type Role = "ADMIN" | "SYSTEM";
const ctx = (o: SeededOrg, role: Role): OrgContext => (role === "ADMIN" ? { orgId: o.orgId, userId: o.adminId, role } : { orgId: o.orgId, role });
const as = <T>(o: SeededOrg, fn: (tx: Tx) => Promise<T>, role: Role = "ADMIN") => withOrgContext<T>(app.db, ctx(o, role), fn);
const NOW = new Date("2027-01-18T09:00:00Z");
const PDF = Buffer.from("%PDF-1.7 ".padEnd(200, "x"));
let platformSeq = 9_000_000 + Math.floor(Math.random() * 1_000_000);

/** Facture échue le 15/01/2027 (108 € TTC). */
const DUE = "2027-01-15";
const org = (label: string) => seedQuoteReadyOrg(owner, label);
const invoice = (o: SeededOrg, opt: Parameters<typeof seedIssuedInvoice>[2] = {}) => seedIssuedInvoice(app, o, { issuedOn: "2027-01-01", dueOn: DUE, ...opt });

/** La facture est partie par email (action INVOICE_EMAIL terminée). */
async function emailed(o: SeededOrg, inv: string, number: string) {
  const payload = { invoiceId: inv, invoiceNumber: number, pdfSha256: "a".repeat(64), totalTtcCents: 10800, to: "client@exemple.fr", subject: "Facture", text: "Bonjour" };
  const { id } = await as(o, (tx) => createPendingAction(tx, { orgId: o.orgId, kind: "INVOICE_EMAIL", payload, source: "dirigeant" }));
  await as(o, (tx) => approvePendingAction(tx, { id, userId: o.adminId, payloadSha256: payloadSha256("INVOICE_EMAIL", payload), now: new Date("2027-01-02T09:00:00Z"), approvalId: randomUUID() }));
  const [row] = await owner.db.select().from(pendingActions).where(eq(pendingActions.id, id));
  await as(o, async (tx) => {
    await claimPendingAction(tx, { id, approvalId: row!.approvalId!, now: new Date("2027-01-02T09:00:10Z") });
    await finishPendingAction(tx, { id, outcome: null });
  }, "SYSTEM");
}
/** Facture déposée sur la plateforme ; renvoie son numéro chez la plateforme. */
async function deposited(o: SeededOrg, inv: string): Promise<number> {
  const q = await as(o, (tx) => queueOutgoing(tx, inv, o.adminId, NOW));
  if ("error" in q) throw new Error(q.error);
  const pid = platformSeq++;
  await as(o, async (tx) => {
    await claimOutgoing(tx, q.id, NOW);
    await keepOutgoingFile(tx, q.id, PDF);
    await settleOutgoing(tx, q.id, { deposited: { platformId: pid } }, NOW);
  }, "SYSTEM");
  return pid;
}
/** Facture émise, échue le 15/01, déjà envoyée au client par email. */
async function sentInvoice(o: SeededOrg, opt: Parameters<typeof seedIssuedInvoice>[2] = {}) {
  const i = await invoice(o, opt);
  await emailed(o, i.invoiceId, i.number);
  return i;
}
const prepare = (o: SeededOrg, today: string) => as(o, (tx) => prepareReminders(tx, today), "SYSTEM");
const remindersOf = (o: SeededOrg, inv: string) =>
  as(o, async (tx) =>
    tx.execute<{ step: number; status: string; payload: Record<string, unknown>; action_id: string }>(
      sql`select r.step, a.status, a.payload, a.id as action_id from invoice_reminders r join pending_actions a on a.id = r.action_id where r.invoice_id = ${inv} order by r.created_at, r.step`,
    ),
  );
const rejectedBy = async (actionId: string) =>
  (await owner.db.select({ userId: pendingActionEvents.userId }).from(pendingActionEvents).where(sql`${pendingActionEvents.actionId} = ${actionId} and ${pendingActionEvents.event} = 'REJECTED'`))[0]?.userId;
const pay = (o: SeededOrg, inv: string, amountCents: number) =>
  as(o, async (tx) => {
    const r = await recordPayment(tx, inv, { paidOn: "2027-01-17", method: "VIREMENT", amountCents }, o.adminId);
    if ("error" in r) throw new Error(r.error);
    return r.id;
  });
/** Envoi réclamé puis terminé avec ce résultat (null = parti). */
async function settle(o: SeededOrg, actionId: string, outcome: "REFUSE" | "ERREUR" | "INCERTAIN" | null) {
  const [row] = await owner.db.select().from(pendingActions).where(eq(pendingActions.id, actionId));
  await as(o, (tx) => approvePendingAction(tx, { id: actionId, userId: o.adminId, payloadSha256: row!.payloadSha256, now: NOW, approvalId: randomUUID() }));
  const [ap] = await owner.db.select().from(pendingActions).where(eq(pendingActions.id, actionId));
  await as(o, async (tx) => {
    await claimPendingAction(tx, { id: actionId, approvalId: ap!.approvalId!, now: new Date(NOW.getTime() + 6000) });
    await finishPendingAction(tx, { id: actionId, outcome });
  }, "SYSTEM");
}

describe("préparation des relances", () => {
  it("facture transmise, J+3 : une relance au contenu exact ; deuxième passage : rien", async () => {
    const o = await org("RelPrep");
    const i = await sentInvoice(o);
    expect(await prepare(o, "2027-01-17")).toEqual({ prepared: 0, missingEmail: [] });
    expect(await prepare(o, "2027-01-18")).toEqual({ prepared: 1, missingEmail: [] });
    const [r] = await remindersOf(o, i.invoiceId);
    expect(r).toMatchObject({ step: 1, status: "PENDING_APPROVAL" });
    expect(r!.payload).toMatchObject({
      invoiceId: i.invoiceId,
      invoiceNumber: i.number,
      step: 1,
      balanceCents: 10800,
      dueOn: DUE,
      to: "client@exemple.fr",
      toName: "Mme Payet",
      subject: `Relance — Facture ${i.number} — PLOMBERIE RelPrep`,
    });
    expect(String(r!.payload["text"])).toContain("Petit rappel");
    expect(String(r!.payload["text"])).toContain("Vous trouverez");
    const [{ source }] = (await owner.db.select({ source: pendingActions.source }).from(pendingActions).where(eq(pendingActions.id, r!.action_id))) as [{ source: string }];
    expect(source).toBe("relance");
    expect(await prepare(o, "2027-01-18")).toEqual({ prepared: 0, missingEmail: [] });
    expect(await prepare(o, "2027-01-24")).toEqual({ prepared: 0, missingEmail: [] });
  });

  it("une relance impossible à préparer n'empêche pas les autres (nom d'entreprise très long, email illisible)", async () => {
    const o = await org("RelRobuste");
    await owner.db.execute(sql`update organizations set legal_name = ${"Plomberie ".repeat(19).trim()} where id = ${o.orgId}`);
    const bad = await sentInvoice(o);
    const good = await sentInvoice(o);
    // Adresse enregistrée avant les contrôles actuels : illisible pour l'envoi.
    await owner.db.execute(sql`update clients set email = 'client@intranet' where id = ${bad.clientId}`);
    expect(await prepare(o, "2027-01-18")).toEqual({ prepared: 1, missingEmail: [], skipped: [bad.invoiceId] });
    const [r] = await remindersOf(o, good.invoiceId);
    expect(String(r!.payload["subject"]).length).toBeLessThanOrEqual(200);
    expect(await remindersOf(o, bad.invoiceId)).toHaveLength(0);
  });

  it("tutoiement lu dans la Mémoire d'entreprise ; 40 € seulement à J+20 pour un client professionnel", async () => {
    const o = await org("RelTu");
    await owner.db.insert(companyMemory).values({ organizationId: o.orgId, data: { offers: [], workDays: [], workHours: null, clientAddress: "TU", tone: null }, updatedBy: o.adminId });
    const pro = await sentInvoice(o);
    const part = await sentInvoice(o, { clientKind: "PARTICULIER" });
    await prepare(o, "2027-02-04");
    const [rp] = await remindersOf(o, pro.invoiceId);
    const [rq] = await remindersOf(o, part.invoiceId);
    expect(rp!.step).toBe(3);
    expect(String(rp!.payload["text"])).toContain("Tu trouveras");
    expect(String(rp!.payload["text"])).toContain("40 €");
    expect(String(rq!.payload["text"])).not.toContain("40 €");
  });

  it("facture jamais transmise : rien ; déposée sur la plateforme : relancée", async () => {
    const o = await org("RelTrans");
    const never = await invoice(o);
    const dep = await invoice(o);
    await deposited(o, dep.invoiceId);
    await prepare(o, "2027-01-18");
    expect(await remindersOf(o, never.invoiceId)).toHaveLength(0);
    expect(await remindersOf(o, dep.invoiceId)).toHaveLength(1);
  });

  it("J+10 avec la relance 1 encore à valider : la 1 est écartée par Timbak, la 2 préparée", async () => {
    const o = await org("RelRepl");
    const i = await sentInvoice(o);
    await prepare(o, "2027-01-18");
    expect(await prepare(o, "2027-01-25")).toMatchObject({ prepared: 1 });
    const rs = await remindersOf(o, i.invoiceId);
    expect(rs.map((r) => [r.step, r.status])).toEqual([
      [1, "REJECTED"],
      [2, "PENDING_APPROVAL"],
    ]);
    expect(await rejectedBy(rs[0]!.action_id)).toBeNull();
  });

  it("relance ignorée par le dirigeant : l'étape est consommée", async () => {
    const o = await org("RelIgn");
    const i = await sentInvoice(o);
    await prepare(o, "2027-01-18");
    const [r] = await remindersOf(o, i.invoiceId);
    await as(o, (tx) => rejectPendingAction(tx, { id: r!.action_id, userId: o.adminId }));
    expect(await prepare(o, "2027-01-19")).toMatchObject({ prepared: 0 });
    expect(await as(o, (tx) => consumedSteps(tx, [i.invoiceId]))).toEqual(new Map([[i.invoiceId, [1]]]));
    // L'étape suivante vient à son heure.
    expect(await prepare(o, "2027-01-25")).toMatchObject({ prepared: 1 });
  });

  it("ajustement 1 : mise à l'écart automatique sous ADMIN comme sous SYSTEM, sans utilisateur, étape non consommée", async () => {
    for (const role of ["ADMIN", "SYSTEM"] as const) {
      const o = await org(`RelW${role}`);
      const i = await sentInvoice(o);
      await prepare(o, "2027-01-18");
      // Paiement partiel noté en base sans passer par l'API (la mise à l'écart est appelée ici à la main).
      await owner.db.execute(sql`insert into invoice_payments (organization_id, invoice_id, paid_on, method, amount_cents, created_by) values (${o.orgId}, ${i.invoiceId}, '2027-01-17', 'VIREMENT', 3000, ${o.adminId})`);
      expect(await as(o, (tx) => withdrawStaleReminders(tx, i.invoiceId), role)).toBe(1);
      const [r] = await remindersOf(o, i.invoiceId);
      expect(r!.status).toBe("REJECTED");
      expect(await rejectedBy(r!.action_id)).toBeNull();
      expect(await as(o, (tx) => consumedSteps(tx, [i.invoiceId]), role)).toEqual(new Map([[i.invoiceId, []]]));
    }
  });

  it("paiement partiel : relance écartée aussitôt, puis préparée de nouveau au nouveau montant", async () => {
    const o = await org("RelPart");
    const i = await sentInvoice(o);
    await prepare(o, "2027-01-18");
    await pay(o, i.invoiceId, 3000);
    expect((await remindersOf(o, i.invoiceId)).map((r) => r.status)).toEqual(["REJECTED"]);
    expect(await prepare(o, "2027-01-18")).toMatchObject({ prepared: 1 });
    const rs = await remindersOf(o, i.invoiceId);
    expect(rs.map((r) => [r.step, r.status, r.payload["balanceCents"]])).toEqual([
      [1, "REJECTED", 10800],
      [1, "PENDING_APPROVAL", 7800],
    ]);
    expect(String(rs[1]!.payload["text"])).toContain("78,00 €");
  });

  it("paiement annulé : le reste à payer remonte, la relance à valider est écartée", async () => {
    const o = await org("RelCanc");
    const i = await sentInvoice(o);
    const p = await pay(o, i.invoiceId, 3000);
    await prepare(o, "2027-01-18");
    expect((await remindersOf(o, i.invoiceId))[0]!.payload["balanceCents"]).toBe(7800);
    expect(await as(o, (tx) => cancelPayment(tx, i.invoiceId, p, o.adminId))).toBe("OK");
    expect((await remindersOf(o, i.invoiceId)).map((r) => r.status)).toEqual(["REJECTED"]);
  });

  it("payée, avoir complet, refusée ou rejetée par la plateforme : aucune relance, celle à valider écartée", async () => {
    const o = await org("RelExcl");
    const paid = await sentInvoice(o);
    await pay(o, paid.invoiceId, 10800);
    const credited = await sentInvoice(o);
    const refused = await invoice(o);
    const rejected = await invoice(o);
    const pidRef = await deposited(o, refused.invoiceId);
    const pidRej = await deposited(o, rejected.invoiceId);
    await prepare(o, "2027-01-18");
    expect(await remindersOf(o, refused.invoiceId)).toHaveLength(1);
    const cn = await as(o, (tx) => issueCreditNote(tx, credited.invoiceId, { mode: "TOUT", lines: [] }, { now: NOW, userId: o.adminId, buildPdf: async () => new Uint8Array(PDF) }));
    expect(cn).toMatchObject({ number: expect.any(String) });
    await as(o, (tx) =>
      ingestOutgoingEvents(tx, [
        { platformEventId: platformSeq++, platformInvoiceId: pidRef, code: "fr:210", at: "2027-01-18T10:00:00Z", reasonCode: "CMD_ERR" },
        { platformEventId: platformSeq++, platformInvoiceId: pidRej, code: "fr:213", at: "2027-01-18T10:00:00Z" },
      ]),
      "SYSTEM",
    );
    for (const inv of [refused, rejected, credited]) {
      expect((await remindersOf(o, inv.invoiceId)).every((r) => r.status === "REJECTED")).toBe(true);
    }
    expect(await prepare(o, "2027-01-25")).toEqual({ prepared: 0, missingEmail: [] });
    expect(await remindersOf(o, paid.invoiceId)).toHaveLength(0);
  });

  it("arrêt : relance écartée, plus rien ; reprise : l'étape encore due est préparée", async () => {
    const o = await org("RelStop");
    const i = await sentInvoice(o);
    await prepare(o, "2027-01-18");
    expect(await as(o, (tx) => setRemindersStopped(tx, i.invoiceId, true, o.adminId))).toBe("OK");
    expect((await remindersOf(o, i.invoiceId)).map((r) => r.status)).toEqual(["REJECTED"]);
    expect(await prepare(o, "2027-01-26")).toMatchObject({ prepared: 0 });
    expect(await as(o, (tx) => setRemindersStopped(tx, i.invoiceId, false, o.adminId))).toBe("OK");
    expect(await prepare(o, "2027-01-26")).toMatchObject({ prepared: 1 });
    expect((await remindersOf(o, i.invoiceId)).at(-1)).toMatchObject({ step: 2, status: "PENDING_APPROVAL" });
    expect(await as(o, (tx) => setRemindersStopped(tx, randomUUID(), true, o.adminId))).toBe("INTROUVABLE");
  });

  it("sans email : rien de préparé, listée ; email ajouté plus tard : l'étape encore due (pas l'ancienne)", async () => {
    const o = await org("RelMail");
    const i = await sentInvoice(o, { clientEmail: null });
    expect(await prepare(o, "2027-01-18")).toEqual({ prepared: 0, missingEmail: [i.invoiceId] });
    expect((await as(o, (tx) => reminderCandidates(tx, "2027-01-18"))).map((c) => [c.invoiceId, c.step, c.to])).toEqual([[i.invoiceId, 1, null]]);
    await owner.db.update(clients).set({ email: "nouveau@exemple.fr" }).where(eq(clients.id, i.clientId));
    expect(await prepare(o, "2027-01-26")).toEqual({ prepared: 1, missingEmail: [] });
    expect((await remindersOf(o, i.invoiceId)).map((r) => [r.step, r.payload["to"]])).toEqual([[2, "nouveau@exemple.fr"]]);
  });

  it("ajustement 2 : après un refus de l'envoi, rien tant que l'email ne change pas ; après une erreur, préparée de nouveau", async () => {
    const o = await org("RelRef");
    const i = await sentInvoice(o);
    await prepare(o, "2027-01-18");
    const [r] = await remindersOf(o, i.invoiceId);
    await settle(o, r!.action_id, "REFUSE");
    expect(await prepare(o, "2027-01-19")).toMatchObject({ prepared: 0 });
    expect(await as(o, (tx) => consumedSteps(tx, [i.invoiceId]))).toEqual(new Map([[i.invoiceId, [1]]]));
    await owner.db.update(clients).set({ email: "corrige@exemple.fr" }).where(eq(clients.id, i.clientId));
    expect(await prepare(o, "2027-01-19")).toMatchObject({ prepared: 1 });
    const [, again] = await remindersOf(o, i.invoiceId);
    await settle(o, again!.action_id, "ERREUR");
    expect(await prepare(o, "2027-01-19")).toMatchObject({ prepared: 1 });
    // Envoi non confirmé : l'étape est consommée (jamais de double relance).
    const third = (await remindersOf(o, i.invoiceId)).at(-1)!;
    await settle(o, third.action_id, "INCERTAIN");
    expect(await prepare(o, "2027-01-19")).toMatchObject({ prepared: 0 });
  });

  it("ajustement 3 : la carte « attend l'email » suit exactement la sélection des relances", async () => {
    const o = await org("RelCard");
    const ok = await sentInvoice(o, { clientEmail: null });
    const notSent = await invoice(o, { clientEmail: null });
    const tooLate = await sentInvoice(o, { clientEmail: null, issuedOn: "2026-11-01", dueOn: "2026-11-15" });
    const stopped = await sentInvoice(o, { clientEmail: null });
    await as(o, (tx) => setRemindersStopped(tx, stopped.invoiceId, true, o.adminId));
    const res = await prepare(o, "2027-01-18");
    expect(res.missingEmail).toEqual([ok.invoiceId]);
    expect(res.missingEmail).not.toContain(notSent.invoiceId);
    expect(res.missingEmail).not.toContain(tooLate.invoiceId);
  });

  it("deux passages en même temps : une seule relance", async () => {
    const o = await org("RelPar");
    const i = await sentInvoice(o);
    const others = await Promise.all([sentInvoice(o), sentInvoice(o), sentInvoice(o)]);
    const runs = await Promise.all(Array.from({ length: 6 }, () => prepare(o, "2027-01-18")));
    expect(runs.reduce((n, r) => n + r.prepared, 0)).toBe(4);
    for (const inv of [i, ...others]) expect(await remindersOf(o, inv.invoiceId)).toHaveLength(1);
  });

  it("historique de la facture : à valider, envoyée, écartée, ignorée", async () => {
    const o = await org("RelHist");
    const i = await sentInvoice(o);
    await prepare(o, "2027-01-18");
    const [r1] = await remindersOf(o, i.invoiceId);
    await settle(o, r1!.action_id, null);
    await prepare(o, "2027-01-25");
    await pay(o, i.invoiceId, 1000);
    await prepare(o, "2027-01-25");
    const last = (await remindersOf(o, i.invoiceId)).at(-1)!;
    await as(o, (tx) => rejectPendingAction(tx, { id: last.action_id, userId: o.adminId }));
    const h = await as(o, (tx) => reminderHistory(tx, i.invoiceId));
    expect(h.map((x) => [x.step, x.status])).toEqual([
      [1, "ENVOYEE"],
      [2, "ECARTEE"],
      [2, "IGNOREE"],
    ]);
    expect(h[0]!.at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("isolation : B ne prépare, n'arrête et ne lit rien de A", async () => {
    const A = await org("RelIsoA");
    const B = await org("RelIsoB");
    const i = await sentInvoice(A);
    expect(await prepare(B, "2027-01-18")).toEqual({ prepared: 0, missingEmail: [] });
    expect(await as(B, (tx) => setRemindersStopped(tx, i.invoiceId, true, B.adminId))).toBe("INTROUVABLE");
    expect(await as(B, (tx) => reminderHistory(tx, i.invoiceId))).toEqual([]);
    expect(await as(B, (tx) => withdrawStaleReminders(tx, i.invoiceId), "SYSTEM")).toBe(0);
    expect(await prepare(A, "2027-01-18")).toMatchObject({ prepared: 1 });
  });

  it("client archivé (Classeur, ADR-043) : ses relances d'impayés continuent", async () => {
    const o = await org("RelArch");
    const i = await sentInvoice(o);
    await as(o, (tx) => tx.update(clients).set({ archivedAt: new Date() }).where(eq(clients.id, i.clientId)));
    expect(await prepare(o, "2027-01-18")).toEqual({ prepared: 1, missingEmail: [] });
  });
});
