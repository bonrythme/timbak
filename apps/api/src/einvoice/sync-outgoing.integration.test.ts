import { appDb, ownerDb } from "@timbak/db/testing";
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { draftInvoice, KEY, outgoingServer, readyOrg, req, seenOf, type OutT } from "./outgoing-test-support.js";
import { runOutgoing } from "./send-job.js";
import { syncOrg } from "./sync.js";

/*
 * T2.4 étape 3b (ADR-033) — lecture planifiée étendue : dépôts restés en attente relancés, dépôts incertains tranchés
 * AVANT la lecture des statuts, statuts de nos factures rangés sous la bonne facture avant que le curseur avance,
 * « Encaissée » envoyés une fois.
 */
const app = appDb();
const owner = ownerDb();
afterAll(async () => {
  await app.close();
  await owner.close();
});

async function issued(t: OutT) {
  const a = await readyOrg(t, owner);
  const d = await draftInvoice(t, a.token, a.clientId);
  expect((await req(t, "POST", `/invoices/${d.id}/issue`, a.token, seenOf(d))).json()).toMatchObject({ status: "EMISE" });
  const outgoingId = t.queue.deposits.at(-1)!.outgoingId;
  const deps = { db: app.db, platform: t.platform, tokenKey: KEY, now: () => t.clock.now };
  return { ...a, invoiceId: d.id, outgoingId, deps };
}
const state = async (id: string) => (await owner.db.execute<{ state: string; failure: string | null }>(sql`select state, failure from einvoice_outgoing where id = ${id}`))[0]!;
const outEvents = (invoiceId: string) => owner.db.execute<{ status_code: string; reason_code: string | null; note: string | null }>(sql`select status_code, reason_code, note from einvoice_outgoing_events where invoice_id = ${invoiceId} order by occurred_at, platform_event_id`);
/** Paiements notés il y a plus de 10 minutes (délai minimum avant « Encaissée », décision de Nicolas du 14/12). */
async function setPaymentAge(invoiceId: string, minutes: number) {
  await owner.db.execute(sql`alter table invoice_payments disable trigger invoice_payments_no_change`);
  try {
    await owner.db.execute(sql`update invoice_payments set created_at = now() - make_interval(mins => ${minutes}) where invoice_id = ${invoiceId}`);
  } finally {
    await owner.db.execute(sql`alter table invoice_payments enable always trigger invoice_payments_no_change`);
  }
}
const age = (invoiceId: string) => setPaymentAge(invoiceId, 11);
const eventCursor = async (orgId: string) => (await owner.db.execute<{ c: string | null }>(sql`select event_cursor as c from einvoice_connections where organization_id = ${orgId}`))[0]!.c;

describe("lecture planifiée : nos factures", () => {
  it("dépôt resté en attente (réveil perdu) → déposé une seule fois par la lecture", async () => {
    const t = outgoingServer(app.db);
    const s = await issued(t);
    expect(await syncOrg(s.deps, s.orgId)).not.toHaveProperty("error");
    expect(await state(s.outgoingId)).toMatchObject({ state: "DEPOSEE" });
    await syncOrg(s.deps, s.orgId);
    expect(t.platform.deposits).toHaveLength(1);
    expect(await runOutgoing(s.deps, s.orgId, s.outgoingId)).toBe("SKIPPED");
  });

  it("dépôt incertain retrouvé AVANT la lecture des statuts : ses statuts sont rangés dès ce passage (jamais sautés)", async () => {
    const t = outgoingServer(app.db);
    const s = await issued(t);
    t.platform.failNext("send", "INCERTAIN", { applied: true });
    expect(await runOutgoing(s.deps, s.orgId, s.outgoingId)).toBe("INCERTAIN");
    const pid = t.platform.deposits[0]!.id;
    t.platform.addEvent(pid, "fr:202");
    t.platform.addEvent(pid, "fr:210", undefined, { reasonCode: "TX_TVA_ERR", note: "Mauvais taux" });
    await syncOrg(s.deps, s.orgId);
    expect(await state(s.outgoingId)).toMatchObject({ state: "DEPOSEE" });
    expect((await outEvents(s.invoiceId)).map((e) => [e.status_code, e.reason_code, e.note])).toEqual([
      ["fr:202", null, null],
      ["fr:210", "TX_TVA_ERR", "Mauvais taux"],
    ]);
    expect(Number(await eventCursor(s.orgId))).toBeGreaterThan(0);
  });

  it("dépôt incertain absent chez la plateforme → pas envoyé (envoi à la main redevenu possible)", async () => {
    const t = outgoingServer(app.db);
    const s = await issued(t);
    t.platform.failNext("send", "INCERTAIN");
    expect(await runOutgoing(s.deps, s.orgId, s.outgoingId)).toBe("INCERTAIN");
    // Juste après : la plateforme peut encore être en train de l'enregistrer → jamais déclarée absente tout de suite.
    await syncOrg(s.deps, s.orgId);
    expect(await state(s.outgoingId)).toMatchObject({ state: "INCERTAIN" });
    t.clock.now = new Date(t.clock.now.getTime() + 11 * 60_000);
    await syncOrg(s.deps, s.orgId);
    expect(await state(s.outgoingId)).toEqual({ state: "PAS_ENVOYEE", failure: "La facture n'est pas arrivée à la plateforme." });
    expect((await req(t, "POST", `/invoices/${s.invoiceId}/einvoice/send`, s.token)).statusCode).toBe(202);
  });

  it("panne pendant la relecture des dépôts : statuts non lus, curseur inchangé, incertain gardé", async () => {
    const t = outgoingServer(app.db);
    const s = await issued(t);
    t.platform.failNext("send", "INCERTAIN", { applied: true });
    await runOutgoing(s.deps, s.orgId, s.outgoingId);
    const before = await eventCursor(s.orgId);
    t.platform.failNext("listOutgoing", "INDISPONIBLE");
    expect(await syncOrg(s.deps, s.orgId)).toEqual({ error: "INDISPONIBLE" });
    expect(await state(s.outgoingId)).toMatchObject({ state: "INCERTAIN" });
    expect(await eventCursor(s.orgId)).toBe(before);
    expect(t.platform.calls.listEvents).toBe(0);
  });

  it("« Encaissée » : envoyé une fois avec le montant du paiement ; paiement annulé avant la lecture → rien", async () => {
    const t = outgoingServer(app.db);
    const s = await issued(t);
    await runOutgoing(s.deps, s.orgId, s.outgoingId);
    const pid = t.platform.deposits[0]!.id;
    const p1 = (await req(t, "POST", `/invoices/${s.invoiceId}/payments`, s.token, { paidOn: "2026-12-14", method: "VIREMENT", amountCents: 4_000 })).json();
    const firstPay = p1.payments.at(-1).id as string;
    await req(t, "POST", `/invoices/${s.invoiceId}/payments`, s.token, { paidOn: "2026-12-14", method: "CHEQUE", amountCents: 1_000 });
    const second = (await req(t, "GET", `/invoices/${s.invoiceId}`, s.token)).json().payments.find((x: { amountCents: number }) => x.amountCents === 1_000).id as string;
    expect((await req(t, "POST", `/invoices/${s.invoiceId}/payments/${second}/cancel`, s.token)).statusCode).toBe(200);
    expect((await req(t, "GET", `/invoices/${s.invoiceId}`, s.token)).json().einvoice.paymentReported).toBe(false);
    await age(s.invoiceId);
    await syncOrg(s.deps, s.orgId);
    await syncOrg(s.deps, s.orgId);
    expect((await req(t, "GET", `/invoices/${s.invoiceId}`, s.token)).json().einvoice.paymentReported).toBe(true);
    expect(t.platform.payments).toEqual([{ invoiceId: pid, amountCents: 4_000, paidOn: "2026-12-14" }]);
    const rep = await owner.db.execute<{ payment_id: string; state: string }>(sql`select payment_id, state from einvoice_payment_reports where invoice_id = ${s.invoiceId} order by created_at`);
    expect(rep.map((r) => [r.payment_id, r.state])).toEqual([
      [firstPay, "ENVOYEE"],
      [second, "ANNULEE"],
    ]);
    // Le « Encaissée » lu ensuite est rangé sous la facture.
    expect((await outEvents(s.invoiceId)).map((e) => e.status_code)).toContain("fr:212");
  });
});

describe("« Encaissée » : pannes et rattachement", () => {
  it("plateforme saturée ou indisponible (rien n'est parti) → « Encaissée » repart au passage suivant", async () => {
    const t = outgoingServer(app.db);
    const s = await issued(t);
    await runOutgoing(s.deps, s.orgId, s.outgoingId);
    await req(t, "POST", `/invoices/${s.invoiceId}/payments`, s.token, { paidOn: "2026-12-14", method: "VIREMENT", amountCents: 4_000 });
    await age(s.invoiceId);
    t.platform.failNext("reportPayment", "INDISPONIBLE");
    await syncOrg(s.deps, s.orgId);
    expect(t.platform.payments).toEqual([]);
    await syncOrg(s.deps, s.orgId);
    expect(t.platform.payments).toHaveLength(1);
    const rep = await owner.db.execute<{ state: string }>(sql`select state from einvoice_payment_reports where invoice_id = ${s.invoiceId}`);
    expect(rep.map((r) => r.state)).toEqual(["ENVOYEE"]);
  });

  it("le statut « Encaissée » d'un paiement déjà signalé ne tranche jamais un autre paiement incertain", async () => {
    const t = outgoingServer(app.db);
    const s = await issued(t);
    await runOutgoing(s.deps, s.orgId, s.outgoingId);
    await req(t, "POST", `/invoices/${s.invoiceId}/payments`, s.token, { paidOn: "2026-12-14", method: "VIREMENT", amountCents: 4_000 });
    await req(t, "POST", `/invoices/${s.invoiceId}/payments`, s.token, { paidOn: "2026-12-14", method: "CHEQUE", amountCents: 1_000 });
    // Même passage : le 1er part, le 2e reste incertain (rien n'est arrivé) ; le statut du 1er est lu au passage suivant.
    const real = t.platform.reportPayment.bind(t.platform);
    let n = 0;
    t.platform.reportPayment = async (tk, pid, p) => (++n === 2 ? { error: "INCERTAIN" as const } : real(tk, pid, p));
    await age(s.invoiceId);
    await syncOrg(s.deps, s.orgId);
    await syncOrg(s.deps, s.orgId);
    const rep = await owner.db.execute<{ amount_cents: string; state: string }>(sql`select amount_cents, state from einvoice_payment_reports where invoice_id = ${s.invoiceId} order by created_at`);
    expect(rep.map((r) => [Number(r.amount_cents), r.state])).toEqual([
      [4_000, "ENVOYEE"],
      [1_000, "INCERTAINE"],
    ]);
  });
});

describe("ce que l'écran lit (fiche et liste des factures)", () => {
  it("refus du client : étiquette, motif en mots simples et note dans la fiche et la liste ; le salarié n'y a pas accès", async () => {
    const t = outgoingServer(app.db);
    const s = await issued(t);
    const detail = async () => (await req(t, "GET", `/invoices/${s.invoiceId}`, s.token)).json().einvoice;
    const listed = async () => ((await req(t, "GET", "/invoices", s.token)).json().invoices as { id: string; einvoice: unknown }[]).find((i) => i.id === s.invoiceId)!.einvoice;
    const copy = async () => (await req(t, "GET", `/invoices/${s.invoiceId}/email-draft`, s.token)).json().text as string;
    expect(await copy()).not.toContain("Copie :");
    expect(await detail()).toEqual({ label: "EN_COURS", reason: null, note: null, canSend: false, paymentReported: false });
    await runOutgoing(s.deps, s.orgId, s.outgoingId);
    const pid = t.platform.deposits[0]!.id;
    t.platform.addEvent(pid, "fr:202");
    t.platform.addEvent(pid, "fr:210", undefined, { reasonCode: "TX_TVA_ERR", note: "10 % pas 20 %" });
    await syncOrg(s.deps, s.orgId);
    const refused = { label: "REFUSEE", reason: "Le client dit : le taux de TVA est faux.", note: "10 % pas 20 %", canSend: false, paymentReported: false };
    expect(await detail()).toEqual(refused);
    expect(await listed()).toEqual(refused);
    expect(await copy()).toContain("Copie : la facture officielle vous a été transmise par votre plateforme de facturation.");
    const fieldCode = (await req(t, "POST", "/team/field-users", s.token, { displayName: "Léa" })).json().code as string;
    const field = (await t.server.inject({ method: "POST", url: "/auth/pair", payload: { code: fieldCode } })).json().token as string;
    const asField = [await req(t, "GET", `/invoices/${s.invoiceId}`, field), await req(t, "GET", "/invoices", field)];
    for (const r of asField) {
      expect(r.statusCode).toBe(403);
      expect(r.body).not.toContain("einvoice");
    }
  });

  it("dépôt réclamé à l'instant : « Envoi en cours » ; resté incertain plus de 2 minutes : « Envoi à vérifier »", async () => {
    const t = outgoingServer(app.db);
    const label = async (token: string, id: string) => (await req(t, "GET", `/invoices/${id}`, token)).json().einvoice.label as string;
    const a = await issued(t);
    t.clock.now = new Date(); // réclamé maintenant (heure de la base)
    t.platform.failNext("send", "INCERTAIN");
    expect(await runOutgoing(a.deps, a.orgId, a.outgoingId)).toBe("INCERTAIN");
    expect(await label(a.token, a.invoiceId)).toBe("EN_COURS");
    t.clock.now = new Date(Date.now() - 3 * 60_000);
    const b = await issued(t);
    t.platform.failNext("send", "INCERTAIN");
    expect(await runOutgoing(b.deps, b.orgId, b.outgoingId)).toBe("INCERTAIN");
    expect(await label(b.token, b.invoiceId)).toBe("A_VERIFIER");
  });

  it("facture par email (client hors annuaire) : aucun envoi affiché", async () => {
    const t = outgoingServer(app.db);
    const a = await readyOrg(t, owner, { clientSiren: null });
    const d = await draftInvoice(t, a.token, a.clientId);
    await req(t, "POST", `/invoices/${d.id}/issue`, a.token, seenOf(d));
    expect((await req(t, "GET", `/invoices/${d.id}`, a.token)).json().einvoice).toBeNull();
  });

  it("« Encaissée » : jamais avant 10 minutes après la saisie du paiement (fenêtre d'annulation garantie)", async () => {
    const t = outgoingServer(app.db);
    const s = await issued(t);
    await runOutgoing(s.deps, s.orgId, s.outgoingId);
    await req(t, "POST", `/invoices/${s.invoiceId}/payments`, s.token, { paidOn: "2026-12-14", method: "VIREMENT", amountCents: 4_000 });
    await setPaymentAge(s.invoiceId, 9);
    await syncOrg(s.deps, s.orgId);
    expect(t.platform.payments).toEqual([]);
    await setPaymentAge(s.invoiceId, 11);
    await syncOrg(s.deps, s.orgId);
    expect(t.platform.payments).toHaveLength(1);
  });
});
