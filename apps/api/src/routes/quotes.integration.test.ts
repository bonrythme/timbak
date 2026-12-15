import { createHash } from "node:crypto";
import { leaderSignatures, organizations, organizationTaxSettings } from "@timbak/db";
import { appDb, ownerDb } from "@timbak/db/testing";
import { eq, sql } from "drizzle-orm";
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

/** PNG valide minimal (1 × 1, transparent). */
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6300010000000500010d0a2db40000000049454e44ae426082", "hex");

async function newAdmin(t: T, o: { ready?: boolean; territory?: "FR_METRO" | "REUNION" } = {}) {
  const email = `devis-${crypto.randomUUID().slice(0, 8)}@exemple.fr`;
  const before = t.email.sent.length;
  await t.server.inject({ method: "POST", url: "/auth/signup", payload: { organizationName: "Nom provisoire", displayName: "Paul", email } });
  const code = (await t.waitForEmails(before + 1)).at(-1)!.code;
  const token = (await t.server.inject({ method: "POST", url: "/auth/login/verify", payload: { email, code } })).json().token as string;
  const me = (await req(t, "GET", "/me", token)).json();
  const orgId = me.organization.id as string;
  const userId = me.user.id as string;
  if (o.ready !== false) {
    await owner.db.update(organizations).set({ legalName: "PLOMBERIE DU LAGON", addressLine1: "12 RUE DES LILAS", postalCode: "97400", city: "SAINT-DENIS", legalFormCode: "5499" }).where(eq(organizations.id, orgId));
    await owner.db.insert(organizationTaxSettings).values({ organizationId: orgId, territory: o.territory ?? "FR_METRO", isMicro: false, microActivity: null, cfpCategory: null, vlOption: null, activityStart: null, chargesVat: "YES", confirmedRates: [], confirmedBy: userId });
    await owner.db.insert(leaderSignatures).values({ organizationId: orgId, userId, imagePng: PNG, source: "DRAWN", sha256: createHash("sha256").update(PNG).digest("hex") });
  }
  return { token, orgId, userId };
}
async function newField(t: T, admin: string) {
  const code = (await req(t, "POST", "/team/field-users", admin, { displayName: "Léa" })).json().code as string;
  return (await t.server.inject({ method: "POST", url: "/auth/pair", payload: { code } })).json().token as string;
}
const client = { name: "Mme Payet", email: "payet@exemple.fr", phone: null, addressLine1: "1 chemin des Roses", addressLine2: null, postalCode: "97410", city: "Saint-Pierre" };
const article = { kind: "ARTICLE", label: "Radiateur 1500 W", reference: null, unit: "PIECE", unitPriceCents: 18_900, vatCategory: "NORMAL", purchasePriceCents: null };
/** Signer comme l'écran : avec la version et le total vus à l'aperçu. */
async function signAsSeen(t: T, id: string, token: string) {
  const seen = (await req(t, "GET", `/quotes/${id}`, token)).json();
  return req(t, "POST", `/quotes/${id}/sign`, token, { updatedAt: seen.updatedAt, totalTtcCents: seen.totalTtcCents });
}
const pose = { catalogItemId: null, label: "Pose", unit: "HEURE", qtyMilli: 1_000, unitPriceCents: 4_500, vatCategory: "NORMAL" };

describe("devis : routes du dirigeant", () => {
  it("date de signature à l'heure locale du territoire : La Réunion passe en 2027 avant la métropole", async () => {
    const t = testServer(app.db, new Date("2026-12-31T20:30:00Z"));
    const draft = { site: null, note: null, validityDays: 30, depositBp: null, lines: [pose] };
    const reunion = await newAdmin(t, { territory: "REUNION" });
    const rClient = (await req(t, "POST", "/clients", reunion.token, client)).json().id as string;
    const rId = (await req(t, "POST", "/quotes", reunion.token, { ...draft, clientId: rClient })).json().id as string;
    const r = await signAsSeen(t, rId, reunion.token);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ number: "D-2027-0001", validUntil: "2027-01-31" });

    const metro = await newAdmin(t);
    const mClient = (await req(t, "POST", "/clients", metro.token, client)).json().id as string;
    const mId = (await req(t, "POST", "/quotes", metro.token, { ...draft, clientId: mClient })).json().id as string;
    const m = await signAsSeen(t, mId, metro.token);
    expect(m.statusCode).toBe(200);
    expect(m.json().number).toMatch(/^D-2026-/);
    expect(m.json().validUntil).toBe("2027-01-30");
  });

  it("parcours : client, brouillon, signature, PDF, accord avec manque, annulation, journal", async () => {
    const t = testServer(app.db, new Date("2026-12-13T10:00:00Z"));
    const { token, orgId } = await newAdmin(t);
    const clientId = (await req(t, "POST", "/clients", token, client)).json().id as string;
    const itemId = (await req(t, "POST", "/catalog", token, article)).json().id as string;
    await req(t, "POST", `/catalog/${itemId}/reception`, token, { quantity: "1" });

    const created = await req(t, "POST", "/quotes", token, {
      clientId,
      site: null,
      note: null,
      validityDays: 30,
      depositBp: null,
      lines: [
        { catalogItemId: itemId, label: "Radiateur 1500 W", unit: "PIECE", qtyMilli: 2_000, unitPriceCents: 18_900, vatCategory: "NORMAL" },
        { ...pose, qtyMilli: 3_000 },
      ],
    });
    expect(created.statusCode).toBe(201);
    const id = created.json().id as string;
    expect(created.json()).toMatchObject({ status: "BROUILLON", totalHtCents: 51_300, totalVatCents: 10_260, totalTtcCents: 61_560, signBlockers: [] });

    const signed = await signAsSeen(t, id, token);
    expect(signed.statusCode).toBe(200);
    expect(signed.json()).toMatchObject({ status: "SIGNE", number: "D-2026-0001", validUntil: "2027-01-12", hasPdf: true });

    const pdf = await req(t, "GET", `/quotes/${id}/pdf`, token);
    expect(pdf.statusCode).toBe(200);
    expect(pdf.headers["content-type"]).toBe("application/pdf");
    expect(pdf.headers["content-disposition"]).toBe('attachment; filename="D-2026-0001.pdf"');
    expect(pdf.rawPayload.subarray(0, 5).toString()).toBe("%PDF-");
    const logs = await owner.db.execute<{ sha256: string; action: string }>(sql`select sha256, action from audit_logs where organization_id = ${orgId} and entity_id = ${id}`);
    expect([...logs]).toEqual([{ action: "QUOTE_SIGNED", sha256: createHash("sha256").update(pdf.rawPayload).digest("hex") }]);

    expect((await req(t, "PUT", `/quotes/${id}`, token, { clientId, site: null, note: null, validityDays: 30, depositBp: null, lines: [] })).statusCode).toBe(409);

    const acc = await req(t, "POST", `/quotes/${id}/accept`, token);
    expect(acc.json()).toEqual({ alreadyAccepted: false, reserved: [{ label: "Radiateur 1500 W", unit: "PIECE", qtyMilli: 2_000 }], toOrder: [{ label: "Radiateur 1500 W", unit: "PIECE", missingMilli: 1_000 }], folderId: null });
    expect((await req(t, "POST", `/quotes/${id}/accept`, token)).json()).toMatchObject({ alreadyAccepted: true });
    expect((await req(t, "GET", "/catalog", token)).json().items[0].stock).toMatchObject({ physicalMilli: 1_000, reservedMilli: 2_000, state: "A_COMMANDER" });

    expect((await req(t, "POST", `/quotes/${id}/cancel`, token)).json().status).toBe("ANNULE");
    expect((await req(t, "GET", "/catalog", token)).json().items[0].stock).toMatchObject({ reservedMilli: 0 });

    const list = (await req(t, "GET", "/quotes", token)).json().quotes;
    expect(list[0]).toMatchObject({ id, number: "D-2026-0001", status: "ANNULE", clientName: "Mme Payet", totalTtcCents: 61_560 });
    await t.server.close();
  });

  it("le devis a changé depuis l'aperçu → 409 DEVIS_CHANGE, rien n'est signé ; corps manquant → 400", async () => {
    const t = testServer(app.db);
    const { token } = await newAdmin(t);
    const clientId = (await req(t, "POST", "/clients", token, client)).json().id as string;
    const draft = { clientId, site: null, note: null, validityDays: 30, depositBp: null, lines: [pose] };
    const seen = (await req(t, "POST", "/quotes", token, draft)).json();
    expect((await req(t, "POST", `/quotes/${seen.id}/sign`, token)).statusCode).toBe(400);
    expect((await req(t, "POST", `/quotes/${seen.id}/sign`, token, { updatedAt: seen.updatedAt, totalTtcCents: seen.totalTtcCents + 1 })).json()).toEqual({ error: "DEVIS_CHANGE" });
    await new Promise((r) => setTimeout(r, 5));
    await req(t, "PUT", `/quotes/${seen.id}`, token, { ...draft, lines: [{ ...pose, qtyMilli: 2_000 }] });
    const stale = await req(t, "POST", `/quotes/${seen.id}/sign`, token, { updatedAt: seen.updatedAt, totalTtcCents: seen.totalTtcCents });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toEqual({ error: "DEVIS_CHANGE" });
    expect((await req(t, "GET", `/quotes/${seen.id}`, token)).json()).toMatchObject({ status: "BROUILLON", number: null });
    expect((await signAsSeen(t, seen.id, token)).json()).toMatchObject({ status: "SIGNE", number: "D-2026-0001" });
    await t.server.close();
  });

  it("blocages : signature manquante, taux à confirmer, identité → 409 avec le code", async () => {
    const t = testServer(app.db);
    const { token } = await newAdmin(t, { ready: false });
    const clientId = (await req(t, "POST", "/clients", token, client)).json().id as string;
    const q = (await req(t, "POST", "/quotes", token, { clientId, site: null, note: null, validityDays: 30, depositBp: null, lines: [pose] })).json();
    expect(q.signBlockers).toEqual(["SIGNATURE_MANQUANTE", "TAUX_A_CONFIRMER", "IDENTITE_MANQUANTE"]);
    const r = await signAsSeen(t, q.id, token);
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: "SIGNATURE_MANQUANTE" });
    await t.server.close();
  });

  it("corriger, refuser, abandonner un brouillon ; réglages", async () => {
    const t = testServer(app.db);
    const { token } = await newAdmin(t);
    const clientId = (await req(t, "POST", "/clients", token, client)).json().id as string;
    const draft = { clientId, site: null, note: null, validityDays: 30, depositBp: null, lines: [pose] };
    const a = (await req(t, "POST", "/quotes", token, draft)).json().id as string;
    await signAsSeen(t, a, token);
    const copy = await req(t, "POST", `/quotes/${a}/correct`, token);
    expect(copy.statusCode).toBe(201);
    expect(copy.json()).toMatchObject({ status: "BROUILLON", number: null });
    expect((await req(t, "GET", `/quotes/${a}`, token)).json()).toMatchObject({ status: "REMPLACE", replacedByQuoteId: copy.json().id });
    // La correction d'un devis signé ne s'abandonne pas (l'ancien reste « Remplacé ») ; un brouillon ordinaire, si.
    expect((await req(t, "POST", `/quotes/${copy.json().id}/discard`, token)).json()).toEqual({ error: "CORRECTION" });
    const c = (await req(t, "POST", "/quotes", token, draft)).json().id as string;
    expect((await req(t, "POST", `/quotes/${c}/discard`, token)).statusCode).toBe(204);
    const b = (await req(t, "POST", "/quotes", token, draft)).json().id as string;
    await signAsSeen(t, b, token);
    expect((await req(t, "POST", `/quotes/${b}/refuse`, token)).json().status).toBe("REFUSE");
    expect((await req(t, "POST", `/quotes/${b}/discard`, token)).statusCode).toBe(409);

    expect((await req(t, "GET", "/quote-settings", token)).json()).toMatchObject({ validityDays: 30, freeQuote: true });
    const s = { validityDays: 15, paymentTerms: "30 % à la commande, solde à la fin des travaux.", depositBp: 3000, freeQuote: true, insurerName: "Mutuelle Pro", insurancePolicy: "123", insuranceArea: "La Réunion" };
    expect((await req(t, "PUT", "/quote-settings", token, s)).statusCode).toBe(200);
    expect((await req(t, "GET", "/quote-settings", token)).json()).toEqual(s);
    await t.server.close();
  });

  it("données invalides → 400 ; autre entreprise → 404", async () => {
    const t = testServer(app.db);
    const a = await newAdmin(t);
    const b = await newAdmin(t);
    expect((await req(t, "POST", "/clients", a.token, { ...client, name: "" })).statusCode).toBe(400);
    // 3c : pays du client, code de deux lettres majuscules, France par défaut.
    expect((await req(t, "POST", "/clients", a.token, { ...client, country: "be" })).statusCode).toBe(400);
    expect((await req(t, "POST", "/clients", a.token, { ...client, country: "BEL" })).statusCode).toBe(400);
    expect((await req(t, "POST", "/clients", a.token, client)).json()).toMatchObject({ country: "FR" });
    const be = (await req(t, "POST", "/clients", a.token, { ...client, country: "BE" })).json();
    expect(be).toMatchObject({ country: "BE" });
    expect((await req(t, "PUT", `/clients/${be.id}`, a.token, { ...client, country: "DE" })).json()).toMatchObject({ country: "DE" });
    expect((await req(t, "POST", "/quotes", a.token, { clientId: null, site: null, note: null, validityDays: 0, depositBp: null, lines: [] })).statusCode).toBe(400);
    const id = (await req(t, "POST", "/quotes", a.token, { clientId: null, site: null, note: null, validityDays: 30, depositBp: null, lines: [] })).json().id as string;
    const calls: [Method, string, object?][] = [
      ["GET", `/quotes/${id}`],
      ["POST", `/quotes/${id}/sign`, { updatedAt: new Date().toISOString(), totalTtcCents: 0 }],
      ["POST", `/quotes/${id}/accept`],
      ["GET", `/quotes/${id}/pdf`],
      ["GET", "/quotes/pas-un-id"],
    ];
    for (const [m, u, p] of calls) expect({ u, s: (await req(t, m, u, b.token, p)).statusCode }).toEqual({ u, s: 404 });
    await t.server.close();
  });

  it("salarié : 403 sur chaque route", async () => {
    const t = testServer(app.db);
    const { token } = await newAdmin(t);
    const field = await newField(t, token);
    const id = crypto.randomUUID();
    const calls: [Method, string, object?][] = [
      ["GET", "/clients"],
      ["POST", "/clients", client],
      ["PUT", `/clients/${id}`, client],
      ["POST", `/clients/${id}/archive`],
      ["POST", `/clients/${id}/restore`],
      ["GET", "/quote-settings"],
      ["PUT", "/quote-settings", {}],
      ["GET", "/quotes"],
      ["POST", "/quotes", {}],
      ["GET", `/quotes/${id}`],
      ["PUT", `/quotes/${id}`, {}],
      ["POST", `/quotes/${id}/discard`],
      ["POST", `/quotes/${id}/sign`],
      ["POST", `/quotes/${id}/accept`],
      ["POST", `/quotes/${id}/refuse`],
      ["POST", `/quotes/${id}/cancel`],
      ["POST", `/quotes/${id}/correct`],
      ["GET", `/quotes/${id}/pdf`],
    ];
    for (const [m, u, p] of calls) expect({ u, s: (await req(t, m, u, field, p)).statusCode }).toEqual({ u, s: 403 });
    await t.server.close();
  });
});
