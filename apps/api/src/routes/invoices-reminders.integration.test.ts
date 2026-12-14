import { clients, invoiceReminderStops, prepareReminders, withOrgContext } from "@timbak/db";
import { appDb, markInvoiceEmailed, ownerDb, seedIssuedInvoice, type SeededOrg } from "@timbak/db/testing";
import { invoiceDetailDtoSchema, remindersMissingEmailSchema } from "@timbak/shared";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { outgoingServer, readyOrg, req, type OutT } from "../einvoice/outgoing-test-support.js";

/*
 * T2.5 (ADR-035) — routes des relances : arrêt / reprise par facture, historique dans la fiche facture, carte
 * « relance attend l'email » (même sélection que la préparation, ajustement 3). Dirigeant seulement.
 */
const app = appDb();
const owner = ownerDb();
afterAll(async () => {
  await app.close();
  await owner.close();
});
const NOW = new Date("2027-01-18T09:00:00Z");

async function setup() {
  const t = outgoingServer(app.db);
  const a = await readyOrg(t, owner);
  const org: SeededOrg = { orgId: a.orgId, adminId: a.userId, fieldId: "" };
  t.clock.now = NOW;
  return { t, token: a.token, org };
}
async function sent(org: SeededOrg, opt: Parameters<typeof seedIssuedInvoice>[2] = {}) {
  const i = await seedIssuedInvoice(app, org, { issuedOn: "2027-01-01", dueOn: "2027-01-15", ...opt });
  await markInvoiceEmailed(app, org, i.invoiceId, i.number);
  return i;
}
async function field(t: OutT, admin: string) {
  const code = (await req(t, "POST", "/team/field-users", admin, { displayName: "Léa" })).json().code as string;
  return (await t.server.inject({ method: "POST", url: "/auth/pair", payload: { code } })).json().token as string;
}

describe("routes des relances", () => {
  it("arrêter puis reprendre les relances d'une facture : 204, visible dans la fiche, chaque geste gardé", async () => {
    const { t, token, org } = await setup();
    const i = await sent(org);
    const detail = async () => invoiceDetailDtoSchema.parse((await req(t, "GET", `/invoices/${i.invoiceId}`, token)).json());
    expect((await detail()).remindersStopped).toBe(false);
    expect((await req(t, "PUT", `/invoices/${i.invoiceId}/reminders`, token, { stopped: true })).statusCode).toBe(204);
    expect((await detail()).remindersStopped).toBe(true);
    expect((await req(t, "PUT", `/invoices/${i.invoiceId}/reminders`, token, { stopped: false })).statusCode).toBe(204);
    expect((await detail()).remindersStopped).toBe(false);
    const rows = await owner.db.select().from(invoiceReminderStops).where(eq(invoiceReminderStops.invoiceId, i.invoiceId));
    expect(rows.map((r) => [r.stopped, r.by])).toEqual([
      [true, org.adminId],
      [false, org.adminId],
    ]);
    expect((await req(t, "PUT", `/invoices/${i.invoiceId}/reminders`, token, { stopped: "oui" })).statusCode).toBe(400);
    expect((await req(t, "PUT", `/invoices/pas-un-id/reminders`, token, { stopped: true })).statusCode).toBe(404);
  });

  it("historique des relances dans la fiche facture", async () => {
    const { t, token, org } = await setup();
    const i = await sent(org);
    await withOrgContext(app.db, { orgId: org.orgId, role: "SYSTEM" }, (tx) => prepareReminders(tx, "2027-01-18"));
    const d = invoiceDetailDtoSchema.parse((await req(t, "GET", `/invoices/${i.invoiceId}`, token)).json());
    expect(d.paymentReminders).toEqual([{ step: 1, status: "A_VALIDER", at: expect.stringMatching(/^2\d{3}-/) }]);
  });

  it("salarié : 403 ; autre entreprise : 404 et rien de changé", async () => {
    const { t, token, org } = await setup();
    const other = await setup();
    const i = await sent(org);
    const fieldToken = await field(t, token);
    expect((await req(t, "PUT", `/invoices/${i.invoiceId}/reminders`, fieldToken, { stopped: true })).statusCode).toBe(403);
    expect((await req(t, "GET", `/reminders/missing-email`, fieldToken)).statusCode).toBe(403);
    expect((await req(other.t, "PUT", `/invoices/${i.invoiceId}/reminders`, other.token, { stopped: true })).statusCode).toBe(404);
    expect(await owner.db.select().from(invoiceReminderStops).where(eq(invoiceReminderStops.invoiceId, i.invoiceId))).toEqual([]);
  });

  it("ajustement 3 : la carte « attend l'email » exclut non transmise, plus de 60 jours, arrêtée, étape consommée", async () => {
    const { t, token, org } = await setup();
    const ok = await sent(org, { clientEmail: null });
    const notSent = await seedIssuedInvoice(app, org, { issuedOn: "2027-01-01", dueOn: "2027-01-15", clientEmail: null });
    const tooLate = await sent(org, { clientEmail: null, issuedOn: "2026-11-01", dueOn: "2026-11-10" });
    const stopped = await sent(org, { clientEmail: null });
    expect((await req(t, "PUT", `/invoices/${stopped.invoiceId}/reminders`, token, { stopped: true })).statusCode).toBe(204);
    // Relance déjà préparée (étape 1 consommée), puis email retiré de la fiche : pas de carte.
    const consumed = await sent(org);
    await withOrgContext(app.db, { orgId: org.orgId, role: "SYSTEM" }, (tx) => prepareReminders(tx, "2027-01-18"));
    await owner.db.update(clients).set({ email: null }).where(eq(clients.id, consumed.clientId));
    const res = await req(t, "GET", "/reminders/missing-email", token);
    expect(res.statusCode).toBe(200);
    const list = remindersMissingEmailSchema.parse(res.json());
    expect(list.items).toEqual([{ invoiceId: ok.invoiceId, number: ok.number, clientId: ok.clientId }]);
    for (const x of [notSent, tooLate, stopped, consumed]) expect(list.items.map((y) => y.invoiceId)).not.toContain(x.invoiceId);
  });
});
