import { createHash } from "node:crypto";
import { leaderSignatures, organizations, organizationTaxSettings } from "@timbak/db";
import { appDb, ownerDb } from "@timbak/db/testing";
import { eq, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { processActionJob } from "../actions/process-job.js";
import { testServer } from "../test-support.js";

/** Envoi d'une facture ou d'un avoir émis (T2.3, ADR-028) : routes du dirigeant, puis moteur d'actions. */
const app = appDb();
const owner = ownerDb();
afterAll(async () => {
  await app.close();
  await owner.close();
});

type T = ReturnType<typeof testServer>;
const req = (t: T, method: "GET" | "POST" | "PUT", url: string, token: string, payload?: object) =>
  t.server.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}) });
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6300010000000500010d0a2db40000000049454e44ae426082", "hex");
const TODAY = "2026-12-13";

async function newAdmin(t: T) {
  const email = `fenvoi-${crypto.randomUUID().slice(0, 8)}@exemple.fr`;
  const before = t.email.sent.length;
  await t.server.inject({ method: "POST", url: "/auth/signup", payload: { organizationName: "Nom provisoire", displayName: "Paul Hoarau", email } });
  const code = (await t.waitForEmails(before + 1)).at(-1)!.code;
  const token = (await t.server.inject({ method: "POST", url: "/auth/login/verify", payload: { email, code } })).json().token as string;
  const me = (await req(t, "GET", "/me", token)).json();
  const orgId = me.organization.id as string;
  const userId = me.user.id as string;
  await owner.db.update(organizations).set({ legalName: "PLOMBERIE DU LAGON", addressLine1: "12 RUE DES LILAS", postalCode: "97400", city: "SAINT-DENIS", legalFormCode: "1000", siret: "73282932000074" }).where(eq(organizations.id, orgId));
  await owner.db.insert(organizationTaxSettings).values({ organizationId: orgId, territory: "FR_METRO", isMicro: false, microActivity: null, cfpCategory: null, vlOption: null, activityStart: null, chargesVat: "YES", confirmedRates: [], confirmedBy: userId });
  await owner.db.insert(leaderSignatures).values({ organizationId: orgId, userId, imagePng: PNG, source: "DRAWN", sha256: createHash("sha256").update(PNG).digest("hex") });
  await req(t, "PUT", "/invoice-settings", token, { paymentDays: 30, latePenaltyText: "Pénalités de retard : trois fois le taux d'intérêt légal", discountText: "néant", vatNumber: "FR83732829320", vatNumberConfirmed: true, shareCapitalCents: null, registration: null, vatOnDebits: false, approvedCenter: false });
  return { token, orgId, userId };
}
async function issuedInvoice(t: T, token: string, clientEmail: string | null) {
  const clientId = (await req(t, "POST", "/clients", token, { name: "Mme Payet", email: clientEmail, phone: null, addressLine1: "1 chemin", addressLine2: null, postalCode: "97410", city: "Saint-Pierre", kind: "PARTICULIER", siren: null })).json().id as string;
  const d = (await req(t, "POST", "/invoices", token, { clientId, site: null, operationDate: TODAY, purchaseOrder: null, paymentDays: 30, note: null, lines: [{ catalogItemId: null, label: "Pose", unit: "HEURE", qtyMilli: 3_000, unitPriceCents: 4_500, vatCategory: "NORMAL", nature: "SERVICE" }] })).json();
  const issued = await req(t, "POST", `/invoices/${d.id}/issue`, token, { updatedAt: d.updatedAt, totalTtcCents: d.totalTtcCents });
  expect(issued.statusCode).toBe(200);
  return { id: d.id as string, clientId, number: issued.json().number as string, lineId: issued.json().lines[0].id as string };
}
const body = (over: object = {}) => ({ to: "payet@exemple.fr", subject: "Facture", text: "Bonjour", saveEmailOnClient: false, ...over });
async function runJob(t: T) {
  t.clock.now = new Date(t.clock.now.getTime() + 5_000);
  const job = [...t.scheduler.jobs.values()].at(-1)!.job;
  return processActionJob({ db: app.db, email: t.email, now: () => t.clock.now }, job);
}

describe("envoi d'une facture ou d'un avoir", () => {
  it("texte proposé, parcours complet, « Envoyé le » et journal INVOICE_EMAILED", async () => {
    const t = testServer(app.db, new Date("2026-12-13T10:00:00Z"));
    const { token, orgId } = await newAdmin(t);
    const inv = await issuedInvoice(t, token, "payet@exemple.fr");
    const draft = await req(t, "GET", `/invoices/${inv.id}/email-draft`, token);
    expect(draft.statusCode).toBe(200);
    expect(draft.json()).toEqual({
      invoiceNumber: inv.number,
      to: "payet@exemple.fr",
      toName: "Mme Payet",
      subject: `Facture ${inv.number} — PLOMBERIE DU LAGON`,
      text: `Bonjour,\n\nVeuillez trouver ci-joint notre facture n° ${inv.number} d'un montant de 162,00 € TTC, à régler avant le 12/01/2027.\n\nCordialement,\nPaul Hoarau — PLOMBERIE DU LAGON`,
      totalTtcCents: 16_200,
      attachmentName: `Facture-${inv.number}.pdf`,
    });
    const prep = await req(t, "POST", `/invoices/${inv.id}/email`, token, body());
    expect(prep.statusCode).toBe(201);
    const { actionId, payloadSha256 } = prep.json();
    expect((await req(t, "GET", `/actions/${actionId}`, token)).json()).toMatchObject({ kind: "INVOICE_EMAIL", payload: { invoiceNumber: inv.number, totalTtcCents: 16_200, toName: "Mme Payet" } });
    expect((await req(t, "POST", `/actions/${actionId}/approve`, token, { payloadSha256 })).statusCode).toBe(200);
    expect(await runJob(t)).toBe("DONE");
    const sent = t.email.sentEmails.at(-1)!;
    const pdf = await req(t, "GET", `/invoices/${inv.id}/pdf`, token);
    expect(sent.attachments![0]!.name).toBe(`Facture-${inv.number}.pdf`);
    expect(Buffer.from(sent.attachments![0]!.content).equals(pdf.rawPayload)).toBe(true);
    expect((await req(t, "GET", `/invoices/${inv.id}`, token)).json().lastEmail).toMatchObject({ to: "payet@exemple.fr" });
    const logs = await owner.db.execute<{ action: string }>(sql`select action from audit_logs where organization_id = ${orgId} and entity_id = ${inv.id} order by at`);
    expect([...logs].map((l) => l.action)).toEqual(["INVOICE_ISSUED", "INVOICE_EMAILED"]);
  });

  it("avoir : objet « Avoir A-… », pièce jointe Avoir-A-….pdf", async () => {
    const t = testServer(app.db, new Date("2026-12-13T10:00:00Z"));
    const { token } = await newAdmin(t);
    const inv = await issuedInvoice(t, token, "payet@exemple.fr");
    const avoir = (await req(t, "POST", `/invoices/${inv.id}/credit-notes`, token, { mode: "LIGNES", lines: [{ lineId: inv.lineId, qtyMilli: 1_000, backToStock: false }], reason: null })).json();
    const d = (await req(t, "GET", `/invoices/${avoir.id}/email-draft`, token)).json();
    expect(d).toMatchObject({ invoiceNumber: avoir.number, subject: `Avoir ${avoir.number} — PLOMBERIE DU LAGON`, attachmentName: `Avoir-${avoir.number}.pdf`, totalTtcCents: 5_400 });
    expect(d.text).toContain(`qui se rapporte à la facture n° ${inv.number}`);
    const prep = (await req(t, "POST", `/invoices/${avoir.id}/email`, token, body())).json();
    await req(t, "POST", `/actions/${prep.actionId}/approve`, token, { payloadSha256: prep.payloadSha256 });
    expect(await runJob(t)).toBe("DONE");
    expect(t.email.sentEmails.at(-1)!.attachments![0]!.name).toBe(`Avoir-${avoir.number}.pdf`);
  });

  it("PDF remplacé entre la préparation et l'envoi → rien ne part, ERREUR", async () => {
    const t = testServer(app.db, new Date("2026-12-13T10:00:00Z"));
    const { token } = await newAdmin(t);
    const inv = await issuedInvoice(t, token, "payet@exemple.fr");
    const prep = (await req(t, "POST", `/invoices/${inv.id}/email`, token, body())).json();
    await req(t, "POST", `/actions/${prep.actionId}/approve`, token, { payloadSha256: prep.payloadSha256 });
    // La base interdit toute modification du PDF émis : on lève la protection le temps d'une transaction pour simuler l'altération.
    await owner.db.transaction(async (tx) => {
      await tx.execute(sql`alter table invoice_documents disable trigger invoice_documents_no_change`);
      await tx.execute(sql`update invoice_documents set pdf = pdf || '\\x20'::bytea where invoice_id = ${inv.id}`);
      await tx.execute(sql`alter table invoice_documents enable always trigger invoice_documents_no_change`);
    });
    const before = t.email.sentEmails.length;
    expect(await runJob(t)).toBe("FAILED");
    expect(t.email.sentEmails.length).toBe(before);
    expect((await req(t, "GET", `/actions`, token)).json().failed.map((a: { id: string; outcome: string }) => [a.id, a.outcome])).toContainEqual([prep.actionId, "ERREUR"]);
  });

  it("un seul envoi validé par facture : deuxième préparation pendant l'envoi → ENVOI_EN_COURS ; ancien envoi non validé écarté", async () => {
    const t = testServer(app.db, new Date("2026-12-13T10:00:00Z"));
    const { token } = await newAdmin(t);
    const inv = await issuedInvoice(t, token, "payet@exemple.fr");
    const orphan = (await req(t, "POST", `/invoices/${inv.id}/email`, token, body())).json();
    const first = (await req(t, "POST", `/invoices/${inv.id}/email`, token, body())).json();
    expect((await req(t, "POST", `/actions/${orphan.actionId}/approve`, token, { payloadSha256: orphan.payloadSha256 })).statusCode).toBe(409);
    await req(t, "POST", `/actions/${first.actionId}/approve`, token, { payloadSha256: first.payloadSha256 });
    expect((await req(t, "POST", `/invoices/${inv.id}/email`, token, body())).json()).toEqual({ error: "ENVOI_EN_COURS" });
  });

  it("brouillon → PAS_ENVOYABLE ; adresse enregistrée sur la fiche ; salarié 403 ; autre entreprise 404 ; nom imposé 400", async () => {
    const t = testServer(app.db, new Date("2026-12-13T10:00:00Z"));
    const { token } = await newAdmin(t);
    const other = await newAdmin(t);
    const inv = await issuedInvoice(t, token, null);
    const draft = (await req(t, "POST", "/invoices", token, { clientId: null, site: null, operationDate: null, purchaseOrder: null, paymentDays: 30, note: null, lines: [] })).json().id as string;
    expect((await req(t, "POST", `/invoices/${draft}/email`, token, body())).json()).toEqual({ error: "PAS_ENVOYABLE" });
    expect((await req(t, "GET", `/invoices/${draft}/email-draft`, token)).json()).toEqual({ error: "PAS_ENVOYABLE" });
    expect((await req(t, "GET", `/invoices/${inv.id}/email-draft`, token)).json()).toMatchObject({ to: "" });
    expect((await req(t, "POST", `/invoices/${inv.id}/email`, token, body({ saveEmailOnClient: true }))).statusCode).toBe(201);
    expect((await req(t, "GET", `/invoices/${inv.id}/email-draft`, token)).json()).toMatchObject({ to: "payet@exemple.fr" });
    expect((await req(t, "POST", `/invoices/${inv.id}/email`, other.token, body())).statusCode).toBe(404);
    expect((await req(t, "GET", `/invoices/${inv.id}/email-draft`, other.token)).statusCode).toBe(404);
    expect((await req(t, "POST", `/invoices/${inv.id}/email`, token, body({ toName: "Autre" }))).statusCode).toBe(400);
    const fieldCode = (await req(t, "POST", "/team/field-users", token, { displayName: "Léa" })).json().code as string;
    const field = (await t.server.inject({ method: "POST", url: "/auth/pair", payload: { code: fieldCode } })).json().token as string;
    expect((await req(t, "POST", `/invoices/${inv.id}/email`, field, body())).statusCode).toBe(403);
    expect((await req(t, "GET", `/invoices/${inv.id}/email-draft`, field)).statusCode).toBe(403);
  });
});
