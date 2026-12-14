import { createHash } from "node:crypto";
import { invoices, leaderSignatures, organizations, organizationTaxSettings } from "@timbak/db";
import { appDb, ownerDb } from "@timbak/db/testing";
import { invoiceDetailDtoSchema, invoiceListDtoSchema, invoiceSettingsDtoSchema } from "@timbak/shared";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { testServer } from "../test-support.js";

const app = appDb();
const owner = ownerDb();
afterAll(async () => {
  await app.close();
  await owner.close();
});

type T = ReturnType<typeof testServer>;
type Method = "GET" | "POST" | "PUT";
const req = (t: T, method: Method, url: string, token: string, payload?: object) =>
  t.server.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}) });
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6300010000000500010d0a2db40000000049454e44ae426082", "hex");
const TODAY = "2026-12-13";

async function newAdmin(t: T) {
  const email = `facture-${crypto.randomUUID().slice(0, 8)}@exemple.fr`;
  const before = t.email.sent.length;
  await t.server.inject({ method: "POST", url: "/auth/signup", payload: { organizationName: "Nom provisoire", displayName: "Paul", email } });
  const code = (await t.waitForEmails(before + 1)).at(-1)!.code;
  const token = (await t.server.inject({ method: "POST", url: "/auth/login/verify", payload: { email, code } })).json().token as string;
  const me = (await req(t, "GET", "/me", token)).json();
  const orgId = me.organization.id as string;
  const userId = me.user.id as string;
  await owner.db.update(organizations).set({ legalName: "PLOMBERIE DU LAGON", addressLine1: "12 RUE DES LILAS", postalCode: "97400", city: "SAINT-DENIS", legalFormCode: "1000", siret: "73282932000074" }).where(eq(organizations.id, orgId));
  await owner.db.insert(organizationTaxSettings).values({ organizationId: orgId, territory: "FR_METRO", isMicro: false, microActivity: null, cfpCategory: null, vlOption: null, activityStart: null, chargesVat: "YES", confirmedRates: [], confirmedBy: userId });
  await owner.db.insert(leaderSignatures).values({ organizationId: orgId, userId, imagePng: PNG, source: "DRAWN", sha256: createHash("sha256").update(PNG).digest("hex") });
  return { token, orgId, userId };
}
async function newField(t: T, admin: string) {
  const code = (await req(t, "POST", "/team/field-users", admin, { displayName: "Léa" })).json().code as string;
  return (await t.server.inject({ method: "POST", url: "/auth/pair", payload: { code } })).json().token as string;
}
const client = { name: "Garage Rivière", email: "contact@riviere.re", phone: null, addressLine1: "3 rue du Port", addressLine2: null, postalCode: "97420", city: "Le Port", kind: "PROFESSIONNEL", siren: "404833048" };
const settings = { paymentDays: 30, latePenaltyText: "Pénalités de retard : trois fois le taux d'intérêt légal", discountText: "néant", vatNumber: "FR83732829320", vatNumberConfirmed: true, shareCapitalCents: null, registration: null, vatOnDebits: false, approvedCenter: false };

describe("factures : routes du dirigeant", () => {
  it("parcours : devis accepté → facture → émission → PDF → paiement → avoir partiel → correction", async () => {
    const t = testServer(app.db, new Date("2026-12-13T10:00:00Z"));
    const { token } = await newAdmin(t);
    expect(invoiceSettingsDtoSchema.parse((await req(t, "GET", "/invoice-settings", token)).json())).toMatchObject({ vatNumberConfirmed: false, counterStartOpen: true, counterYear: 2026 });
    const put = await req(t, "PUT", "/invoice-settings", token, settings);
    expect(put.statusCode).toBe(200);
    expect(put.json()).toMatchObject({ vatNumber: "FR83732829320", vatNumberConfirmed: true });
    const start = await req(t, "POST", "/invoice-settings/counter-start", token, { lastNumber: 41 });
    expect(start.json()).toMatchObject({ counterStartOpen: false });
    expect((await req(t, "POST", "/invoice-settings/counter-start", token, { lastNumber: 50 })).json()).toEqual({ error: "NUMEROTATION_DEJA_COMMENCEE" });

    const created = await req(t, "POST", "/clients", token, client);
    expect(created.json()).toMatchObject({ kind: "PROFESSIONNEL", siren: "404833048", country: "FR" });
    const clientId = created.json().id as string;
    const quote = (await req(t, "POST", "/quotes", token, { clientId, site: "Atelier", note: null, validityDays: 30, depositBp: null, lines: [{ catalogItemId: null, label: "Pose", unit: "HEURE", qtyMilli: 3_000, unitPriceCents: 4_500, vatCategory: "NORMAL" }] })).json();
    expect((await req(t, "POST", `/quotes/${quote.id}/invoice`, token)).json()).toEqual({ error: "DEVIS_PAS_ACCEPTE" });
    await req(t, "POST", `/quotes/${quote.id}/sign`, token, { updatedAt: quote.updatedAt, totalTtcCents: quote.totalTtcCents });
    await req(t, "POST", `/quotes/${quote.id}/accept`, token);

    const draft = await req(t, "POST", `/quotes/${quote.id}/invoice`, token);
    expect(draft.statusCode).toBe(201);
    const d = invoiceDetailDtoSchema.parse(draft.json());
    expect(d).toMatchObject({ status: "BROUILLON", operationDate: TODAY, site: "Atelier", issueBlockers: [], totalTtcCents: 16_200 });
    expect((await req(t, "POST", `/quotes/${quote.id}/invoice`, token)).json()).toEqual({ error: "DEVIS_DEJA_FACTURE" });
    expect((await req(t, "GET", `/quotes/${quote.id}`, token)).json().invoice).toEqual({ id: d.id, number: null });
    expect((await req(t, "POST", `/quotes/${quote.id}/cancel`, token)).json()).toEqual({ error: "FACTURE_EXISTE" });

    expect((await req(t, "POST", `/invoices/${d.id}/issue`, token, { updatedAt: d.updatedAt, totalTtcCents: 1 })).json()).toEqual({ error: "FACTURE_CHANGEE" });
    const issued = await req(t, "POST", `/invoices/${d.id}/issue`, token, { updatedAt: d.updatedAt, totalTtcCents: d.totalTtcCents });
    expect(issued.statusCode).toBe(200);
    expect(invoiceDetailDtoSchema.parse(issued.json())).toMatchObject({ status: "EMISE", number: "F-2026-0042", state: "A_PAYER", dueOn: "2027-01-12", hasPdf: true });
    expect((await req(t, "GET", `/quotes/${quote.id}`, token)).json().invoice).toEqual({ id: d.id, number: "F-2026-0042" });
    // 3c : la copie figée du client porte son pays (décision des déclarations sur la copie, pas sur la fiche).
    const [snap] = await owner.db.select({ c: invoices.clientSnapshot }).from(invoices).where(eq(invoices.id, d.id));
    expect(snap?.c).toMatchObject({ country: "FR" });
    expect((await req(t, "POST", `/invoices/${d.id}/issue`, token, { updatedAt: d.updatedAt, totalTtcCents: d.totalTtcCents })).json()).toEqual({ error: "PAS_UN_BROUILLON" });
    expect((await req(t, "PUT", `/invoices/${d.id}`, token, { clientId, site: null, operationDate: TODAY, purchaseOrder: null, paymentDays: 30, note: null, lines: [] })).json()).toEqual({ error: "PAS_UN_BROUILLON" });

    const pdf = await req(t, "GET", `/invoices/${d.id}/pdf`, token);
    expect(pdf.statusCode).toBe(200);
    expect(pdf.headers["content-type"]).toBe("application/pdf");
    expect(pdf.headers["content-disposition"]).toContain("F-2026-0042.pdf");

    const paid = await req(t, "POST", `/invoices/${d.id}/payments`, token, { paidOn: TODAY, method: "VIREMENT", amountCents: 6_000 });
    expect(paid.statusCode).toBe(201);
    expect(paid.json()).toMatchObject({ paidCents: 6_000, balanceCents: 10_200, state: "A_PAYER" });
    const pid = paid.json().payments[0].id as string;
    expect((await req(t, "POST", `/invoices/${d.id}/payments/${pid}/cancel`, token)).json()).toMatchObject({ paidCents: 0 });
    expect((await req(t, "POST", `/invoices/${d.id}/payments/${pid}/cancel`, token)).json()).toEqual({ error: "PAIEMENT_DEJA_ANNULE" });
    await req(t, "POST", `/invoices/${d.id}/payments`, token, { paidOn: TODAY, method: "CHEQUE", amountCents: 6_000 });

    const line = issued.json().lines[0].id as string;
    expect((await req(t, "POST", `/invoices/${d.id}/credit-notes`, token, { mode: "LIGNES", lines: [{ lineId: line, qtyMilli: 4_000, backToStock: false }], reason: null })).json()).toEqual({ error: "QUANTITE_TROP_GRANDE" });
    const avoir = await req(t, "POST", `/invoices/${d.id}/credit-notes`, token, { mode: "LIGNES", lines: [{ lineId: line, qtyMilli: 1_000, backToStock: false }], reason: "Une heure de trop" });
    expect(avoir.statusCode).toBe(201);
    expect(invoiceDetailDtoSchema.parse(avoir.json())).toMatchObject({ kind: "AVOIR", number: "A-2026-0001", totalTtcCents: 5_400, note: "Une heure de trop" });

    const corrected = await req(t, "POST", `/invoices/${d.id}/correct`, token);
    expect(corrected.statusCode).toBe(201);
    const copy = invoiceDetailDtoSchema.parse(corrected.json());
    expect(copy).toMatchObject({ status: "BROUILLON", correctsInvoice: { id: d.id, number: "F-2026-0042" } });
    expect(copy.lines.map((l) => l.qtyMilli)).toEqual([2_000]);
    const copyIssued = await req(t, "POST", `/invoices/${copy.id}/issue`, token, { updatedAt: copy.updatedAt, totalTtcCents: copy.totalTtcCents });
    expect(copyIssued.json()).toMatchObject({ number: "F-2026-0043", paidCents: 6_000 });

    const list = invoiceListDtoSchema.parse((await req(t, "GET", "/invoices", token)).json());
    expect(list.invoices.map((i) => i.number).filter(Boolean).sort()).toEqual(["A-2026-0001", "A-2026-0002", "F-2026-0042", "F-2026-0043"]);
    expect(list.invoices.find((i) => i.number === "F-2026-0042")).toMatchObject({ state: "ANNULEE_PAR_AVOIR", cancelledBy: "A-2026-0002" });
    expect(list.invoices.find((i) => i.number === "A-2026-0001")).toMatchObject({ creditedInvoiceNumber: "F-2026-0042" });
    await t.server.close();
  });

  it("brouillon libre : créer, modifier, abandonner ; données invalides → 400", async () => {
    const t = testServer(app.db, new Date("2026-12-13T10:00:00Z"));
    const { token } = await newAdmin(t);
    const body = { clientId: null, site: null, operationDate: null, purchaseOrder: null, paymentDays: 30, note: null, lines: [] };
    expect((await req(t, "POST", "/invoices", token, { ...body, paymentDays: 61 })).statusCode).toBe(400);
    expect((await req(t, "PUT", "/invoice-settings", token, { ...settings, vatNumber: "FR12" })).statusCode).toBe(400);
    expect((await req(t, "POST", "/clients", token, { ...client, siren: "404833049" })).statusCode).toBe(400);
    const c = await req(t, "POST", "/invoices", token, body);
    expect(c.statusCode).toBe(201);
    const id = c.json().id as string;
    expect(c.json().issueBlockers).toContain("CLIENT_INCOMPLET");
    expect((await req(t, "POST", `/invoices/${id}/issue`, token, { updatedAt: c.json().updatedAt, totalTtcCents: 0 })).json()).toEqual({ error: "CLIENT_INCOMPLET" });
    expect((await req(t, "PUT", `/invoices/${id}`, token, { ...body, purchaseOrder: "BC-1" })).json()).toMatchObject({ purchaseOrder: "BC-1" });
    expect((await req(t, "POST", `/invoices/${id}/payments`, token, { paidOn: TODAY, method: "CARTE", amountCents: 100 })).json()).toEqual({ error: "PAS_UNE_FACTURE_EMISE" });
    expect((await req(t, "POST", `/invoices/${id}/discard`, token)).statusCode).toBe(204);
    expect((await req(t, "GET", `/invoices/${id}`, token)).statusCode).toBe(404);
    await t.server.close();
  });

  it("autre entreprise → 404 sur chaque route", async () => {
    const t = testServer(app.db);
    const a = await newAdmin(t);
    const b = await newAdmin(t);
    const id = (await req(t, "POST", "/invoices", a.token, { clientId: null, site: null, operationDate: null, purchaseOrder: null, paymentDays: 30, note: null, lines: [] })).json().id as string;
    const pid = crypto.randomUUID();
    const calls: [Method, string, object?][] = [
      ["GET", `/invoices/${id}`],
      ["PUT", `/invoices/${id}`, { clientId: null, site: null, operationDate: null, purchaseOrder: null, paymentDays: 30, note: null, lines: [] }],
      ["POST", `/invoices/${id}/discard`],
      ["POST", `/invoices/${id}/issue`, { updatedAt: new Date().toISOString(), totalTtcCents: 0 }],
      ["POST", `/invoices/${id}/credit-notes`, { mode: "TOUT", reason: null }],
      ["POST", `/invoices/${id}/correct`],
      ["POST", `/invoices/${id}/payments`, { paidOn: TODAY, method: "CARTE", amountCents: 100 }],
      ["POST", `/invoices/${id}/payments/${pid}/cancel`],
      ["GET", `/invoices/${id}/pdf`],
      ["GET", "/invoices/pas-un-id"],
    ];
    for (const [m, u, p] of calls) expect({ u, s: (await req(t, m, u, b.token, p)).statusCode }).toEqual({ u, s: 404 });
    expect((await req(t, "GET", "/invoices", b.token)).json()).toEqual({ invoices: [] });
    await t.server.close();
  });

  it("salarié : 403 sur chaque route, rien en base", async () => {
    const t = testServer(app.db);
    const { token, orgId } = await newAdmin(t);
    const field = await newField(t, token);
    const id = crypto.randomUUID();
    const calls: [Method, string, object?][] = [
      ["GET", "/invoice-settings"],
      ["PUT", "/invoice-settings", settings],
      ["POST", "/invoice-settings/counter-start", { lastNumber: 1 }],
      ["GET", "/invoices"],
      ["POST", "/invoices", {}],
      ["POST", `/quotes/${id}/invoice`],
      ["GET", `/invoices/${id}`],
      ["PUT", `/invoices/${id}`, {}],
      ["POST", `/invoices/${id}/discard`],
      ["POST", `/invoices/${id}/issue`, {}],
      ["POST", `/invoices/${id}/credit-notes`, {}],
      ["POST", `/invoices/${id}/correct`],
      ["POST", `/invoices/${id}/payments`, {}],
      ["POST", `/invoices/${id}/payments/${id}/cancel`],
      ["GET", `/invoices/${id}/pdf`],
    ];
    for (const [m, u, p] of calls) expect({ u, s: (await req(t, m, u, field, p)).statusCode }).toEqual({ u, s: 403 });
    const rows = await owner.db.execute(`select count(*)::int as n from invoices where organization_id = '${orgId}'`);
    expect(rows[0]).toEqual({ n: 0 });
    await t.server.close();
  });
});
