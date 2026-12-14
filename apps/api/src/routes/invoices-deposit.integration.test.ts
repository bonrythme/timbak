import { createHash } from "node:crypto";
import { leaderSignatures, organizations, organizationTaxSettings } from "@timbak/db";
import { appDb, ownerDb } from "@timbak/db/testing";
import { invoiceDetailDtoSchema, invoiceListDtoSchema, invoiceSettingsDtoSchema } from "@timbak/shared";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { testServer } from "../test-support.js";

/* T2.3 étape 2 (ADR-029) — routes des factures d'acompte et de solde. */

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

const pose = { catalogItemId: null, label: "Pose", unit: "HEURE", qtyMilli: 3_000, unitPriceCents: 4_500, vatCategory: "NORMAL" };
/** Devis accepté : 3 h de pose à 45 € HT (162,00 € TTC), acompte prévu 30 % (48,60 €). */
async function acceptedQuote(t: T, token: string): Promise<string> {
  const clientId = (await req(t, "POST", "/clients", token, client)).json().id as string;
  const quote = (await req(t, "POST", "/quotes", token, { clientId, site: null, note: null, validityDays: 30, depositBp: 3000, lines: [pose] })).json();
  await req(t, "POST", `/quotes/${quote.id}/sign`, token, { updatedAt: quote.updatedAt, totalTtcCents: quote.totalTtcCents });
  await req(t, "POST", `/quotes/${quote.id}/accept`, token);
  return quote.id as string;
}
const depositBody = (mode: string, value: number | null) => ({ mode, value, operationDate: TODAY, paymentDays: 30, note: null });

describe("factures d'acompte et de solde : routes du dirigeant", () => {
  it("parcours : acompte → aperçu → émission → PDF → email → solde qui le déduit", async () => {
    const t = testServer(app.db, new Date("2026-12-13T10:00:00Z"));
    const { token } = await newAdmin(t);
    await req(t, "PUT", "/invoice-settings", token, settings);
    const q = await acceptedQuote(t, token);

    const created = await req(t, "POST", `/quotes/${q}/deposit-invoice`, token);
    expect(created.statusCode).toBe(201);
    const d = invoiceDetailDtoSchema.parse(created.json());
    expect(d).toMatchObject({ kind: "ACOMPTE", status: "BROUILLON", totalTtcCents: 4860, issueBlockers: [], deposit: { mode: "DEVIS", quoteDepositBp: 3000, remainingCents: 16_200 } });

    const tooBig = await req(t, "PUT", `/invoices/${d.id}`, token, depositBody("MONTANT", 16_201));
    expect(tooBig.statusCode).toBe(200);
    expect(tooBig.json().issueBlockers).toContain("ACOMPTE_TROP_GRAND");
    const tb = invoiceDetailDtoSchema.parse(tooBig.json());
    expect((await req(t, "POST", `/invoices/${d.id}/issue`, token, { updatedAt: tb.updatedAt, totalTtcCents: tb.totalTtcCents })).json()).toEqual({ error: "ACOMPTE_TROP_GRAND" });
    expect((await req(t, "PUT", `/invoices/${d.id}`, token, { ...depositBody("POURCENTAGE", 0) })).statusCode).toBe(400);

    const half = invoiceDetailDtoSchema.parse((await req(t, "PUT", `/invoices/${d.id}`, token, depositBody("POURCENTAGE", 5000))).json());
    expect(half).toMatchObject({ totalHtCents: 6750, totalVatCents: 1350, totalTtcCents: 8100 });
    const issued = await req(t, "POST", `/invoices/${d.id}/issue`, token, { updatedAt: half.updatedAt, totalTtcCents: half.totalTtcCents });
    expect(issued.statusCode).toBe(200);
    expect(invoiceDetailDtoSchema.parse(issued.json())).toMatchObject({ kind: "ACOMPTE", status: "EMISE", number: "F-2026-0001", state: "A_PAYER", hasPdf: true });
    const pdf = await req(t, "GET", `/invoices/${d.id}/pdf`, token);
    expect(pdf.statusCode).toBe(200);
    expect(pdf.headers["content-type"]).toContain("application/pdf");
    expect((await req(t, "GET", `/invoices/${d.id}/email-draft`, token)).json().subject).toBe("Facture d'acompte F-2026-0001 — PLOMBERIE DU LAGON");
    expect((await req(t, "GET", `/quotes/${q}`, token)).json().deposits).toEqual([{ id: d.id, number: "F-2026-0001", totalTtcCents: 8100, state: "A_PAYER" }]);
    expect((await req(t, "POST", `/quotes/${q}/cancel`, token)).json()).toEqual({ error: "FACTURE_EXISTE" });
    // Un acompte se modifie par son mode, pas ligne à ligne.
    expect((await req(t, "PUT", `/invoices/${d.id}`, token, depositBody("POURCENTAGE", 1000))).json()).toEqual({ error: "PAS_UN_BROUILLON" });

    const bal = invoiceDetailDtoSchema.parse((await req(t, "POST", `/quotes/${q}/invoice`, token)).json());
    expect(bal).toMatchObject({ kind: "FACTURE", totalTtcCents: 8100, worksTotals: { totalTtcCents: 16_200 } });
    expect(bal.deductions.map((x) => x.number)).toEqual(["F-2026-0001"]);
    expect((await req(t, "PUT", `/invoices/${bal.id}`, token, depositBody("POURCENTAGE", 1000))).statusCode).toBe(404);
    const bi = await req(t, "POST", `/invoices/${bal.id}/issue`, token, { updatedAt: bal.updatedAt, totalTtcCents: bal.totalTtcCents });
    expect(invoiceDetailDtoSchema.parse(bi.json())).toMatchObject({ number: "F-2026-0002", totalTtcCents: 8100 });
    expect((await req(t, "GET", `/invoices/${bal.id}/email-draft`, token)).json().subject).toBe("Facture de solde F-2026-0002 — PLOMBERIE DU LAGON");
    const list = invoiceListDtoSchema.parse((await req(t, "GET", "/invoices", token)).json()).invoices;
    expect(list.map((i) => [i.number, i.kind, i.isBalance])).toEqual(
      expect.arrayContaining([
        ["F-2026-0001", "ACOMPTE", false],
        ["F-2026-0002", "FACTURE", true],
      ]),
    );

    // Erreurs métier en 409 avec leur code.
    expect((await req(t, "POST", `/quotes/${q}/deposit-invoice`, token)).json()).toEqual({ error: "SOLDE_DEJA_EMIS" });
    const credit = await req(t, "POST", `/invoices/${d.id}/credit-notes`, token, { mode: "TOUT", reason: null });
    expect([credit.statusCode, credit.json()]).toEqual([409, { error: "ACOMPTE_DEJA_DEDUIT" }]);
    const lineId = (await req(t, "GET", `/invoices/${d.id}`, token)).json().lines[0].id as string;
    const partial = await req(t, "POST", `/invoices/${d.id}/credit-notes`, token, { mode: "LIGNES", lines: [{ lineId, qtyMilli: 1000, backToStock: false }], reason: null });
    expect([partial.statusCode, partial.json()]).toEqual([409, { error: "AVOIR_TOTAL_SEULEMENT" }]);
    await t.server.close();
  });

  it("autre entreprise → 404", async () => {
    const t = testServer(app.db, new Date("2026-12-13T10:00:00Z"));
    const a = await newAdmin(t);
    const b = await newAdmin(t);
    const q = await acceptedQuote(t, a.token);
    const d = (await req(t, "POST", `/quotes/${q}/deposit-invoice`, a.token)).json().id as string;
    expect((await req(t, "POST", `/quotes/${q}/deposit-invoice`, b.token)).statusCode).toBe(404);
    expect((await req(t, "PUT", `/invoices/${d}`, b.token, depositBody("POURCENTAGE", 1000))).statusCode).toBe(404);
    expect((await req(t, "GET", `/invoices/${d}`, b.token)).statusCode).toBe(404);
    await t.server.close();
  });

  it("salarié : 403, rien en base", async () => {
    const t = testServer(app.db, new Date("2026-12-13T10:00:00Z"));
    const { token, orgId } = await newAdmin(t);
    const field = await newField(t, token);
    const q = await acceptedQuote(t, token);
    expect((await req(t, "POST", `/quotes/${q}/deposit-invoice`, field)).statusCode).toBe(403);
    expect((await req(t, "PUT", `/invoices/${crypto.randomUUID()}`, field, depositBody("POURCENTAGE", 1000))).statusCode).toBe(403);
    const rows = await owner.db.execute(`select count(*)::int as n from invoices where organization_id = '${orgId}'`);
    expect(rows[0]).toEqual({ n: 0 });
    await t.server.close();
  });
});
