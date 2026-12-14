import { createHash } from "node:crypto";
import { leaderSignatures, organizations, organizationTaxSettings } from "@timbak/db";
import { appDb, ownerDb } from "@timbak/db/testing";
import { eq, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { createMemoryEinvoiceQueue } from "../einvoice/bull-einvoice.js";
import { createFakeEInvoicePlatform, type FakeEInvoicePlatform, type PlatformTokens } from "../providers/einvoice.js";
import { testServer } from "../test-support.js";

/*
 * T2.4 étape 3b (ADR-033) — émission d'une facture à un client pro inscrit à l'annuaire : vérification à blanc sans
 * numéro consommé, dépôt mis en file dans la transaction d'émission, annuaire lu hors transaction, panne → « pas
 * envoyée » puis envoi à la main. Dirigeant seulement.
 */
const app = appDb();
const owner = ownerDb();
afterAll(async () => {
  await app.close();
  await owner.close();
});

const KEY = Buffer.alloc(32, 9);
const START = new Date("2026-12-14T10:00:00Z");
const TODAY = "2026-12-14";
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6300010000000500010d0a2db40000000049454e44ae426082", "hex");
function server(platform: FakeEInvoicePlatform = createFakeEInvoicePlatform()) {
  const queue = createMemoryEinvoiceQueue();
  return Object.assign(testServer(app.db, START, { einvoice: { platform, tokenKey: KEY, dailyActivations: 10_000, queue } }), { queue, platform });
}
type T = ReturnType<typeof server>;
const req = (t: T, method: "GET" | "POST" | "PUT", url: string, token: string, payload?: object) =>
  t.server.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}) });

let sirenSeq = 600_000_000 + Math.floor(Math.random() * 300_000) * 1000;
function newSiret(): string {
  for (;;) {
    const siren = String(++sirenSeq);
    for (let n = 0; n < 100_000; n++) {
      const s = siren + String(n).padStart(5, "0");
      const sum = [...s].reverse().reduce((acc, c, i) => {
        let d = Number(c) * (i % 2 ? 2 : 1);
        if (d > 9) d -= 9;
        return acc + d;
      }, 0);
      if (sum % 10 === 0) return s;
    }
  }
}
const settings = { paymentDays: 30, latePenaltyText: "Pénalités de retard : trois fois le taux d'intérêt légal", discountText: "néant", vatNumber: null, vatNumberConfirmed: false, shareCapitalCents: null, registration: null, vatOnDebits: false, approvedCenter: false };

/** Dirigeant prêt à facturer, branché à la plateforme (faux fournisseur), avec un client pro au SIREN donné. */
async function ready(t: T, o: { connect?: boolean; clientSiren?: string | null } = {}) {
  const email = `envoi-${crypto.randomUUID().slice(0, 8)}@exemple.fr`;
  const before = t.email.sent.length;
  await t.server.inject({ method: "POST", url: "/auth/signup", payload: { organizationName: "Nom provisoire", displayName: "Paul", email } });
  const code = (await t.waitForEmails(before + 1)).at(-1)!.code;
  const token = (await t.server.inject({ method: "POST", url: "/auth/login/verify", payload: { email, code } })).json().token as string;
  const me = (await req(t, "GET", "/me", token)).json();
  const orgId = me.organization.id as string;
  const userId = me.user.id as string;
  const siret = newSiret();
  await owner.db.update(organizations).set({ legalName: "PLOMBERIE DU LAGON", addressLine1: "12 RUE DES LILAS", postalCode: "97400", city: "SAINT-DENIS", legalFormCode: "1000", siret, identitySource: "SIRENE" }).where(eq(organizations.id, orgId));
  await owner.db.insert(organizationTaxSettings).values({ organizationId: orgId, territory: "FR_METRO", isMicro: true, microActivity: "SERVICES_BIC", cfpCategory: "ARTISAN", vlOption: false, activityStart: "2020-01-01", chargesVat: "NO", declarationPeriod: "MENSUELLE", confirmedRates: [], confirmedBy: userId });
  await owner.db.insert(leaderSignatures).values({ organizationId: orgId, userId, imagePng: PNG, source: "DRAWN", sha256: createHash("sha256").update(PNG).digest("hex") });
  expect((await req(t, "PUT", "/invoice-settings", token, settings)).statusCode).toBe(200);
  if (o.connect !== false) {
    const url = new URL((await req(t, "POST", "/einvoice/activation", token)).json().url as string);
    expect((await t.server.inject({ method: "GET", url: url.pathname + url.search, remoteAddress: `10.1.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` })).statusCode).toBe(200);
  }
  const clientSiren = o.clientSiren === undefined ? "404833048" : o.clientSiren;
  const client = (
    await req(t, "POST", "/clients", token, { name: "Garage Rivière", email: "contact@riviere.re", phone: null, addressLine1: "3 rue du Port", addressLine2: null, postalCode: "97420", city: "Le Port", kind: clientSiren ? "PROFESSIONNEL" : "PARTICULIER", siren: clientSiren })
  ).json();
  return { token, orgId, siren: siret.slice(0, 9), clientId: client.id as string };
}
async function draft(t: T, token: string, clientId: string) {
  const d = (
    await req(t, "POST", "/invoices", token, {
      clientId,
      site: null,
      operationDate: TODAY,
      purchaseOrder: null,
      paymentDays: 30,
      note: null,
      lines: [{ catalogItemId: null, label: "Pose", unit: "HEURE", qtyMilli: 2_000, unitPriceCents: 4_500, vatCategory: "NORMAL", nature: "SERVICE" }],
    })
  ).json();
  expect(d.issueBlockers).toEqual([]);
  return d as { id: string; updatedAt: string; totalTtcCents: number };
}
const seenOf = (d: { updatedAt: string; totalTtcCents: number }) => ({ updatedAt: d.updatedAt, totalTtcCents: d.totalTtcCents });
const outgoingRows = (invoiceId: string) =>
  owner.db.execute<{ id: string; state: string; failure: string | null }>(sql`select id, state, failure from einvoice_outgoing where invoice_id = ${invoiceId} order by requested_at`);

/** Faux fournisseur qui note tout appel fait pendant qu'une facture ou le compteur de l'entreprise est verrouillé. */
function watchLocks(t: T, orgId: string) {
  const seen: string[] = [];
  const probe = async (what: string) => {
    try {
      await owner.db.transaction(async (tx) => {
        await tx.execute(sql`set local lock_timeout = '50ms'`);
        await tx.execute(sql`select id from invoices where organization_id = ${orgId} for update`);
        await tx.execute(sql`select 1 from invoice_counters where organization_id = ${orgId} for update`);
      });
    } catch {
      seen.push(what);
    }
  };
  const p = t.platform;
  const da = p.directoryActive.bind(p);
  const va = p.validate.bind(p);
  p.directoryActive = async (tk: PlatformTokens, s: string) => {
    await probe("directoryActive");
    return da(tk, s);
  };
  p.validate = async (tk: PlatformTokens, en: unknown, pdf: Uint8Array) => {
    await probe("validate");
    return va(tk, en, pdf);
  };
  return seen;
}

describe("émission et envoi par la plateforme", () => {
  it("vérification à blanc : plateforme, aucun numéro consommé ; émission → dépôt mis en file ; aucun appel sous verrou", async () => {
    const t = server();
    const a = await ready(t);
    const locked = watchLocks(t, a.orgId);
    const d = await draft(t, a.token, a.clientId);
    const check = await req(t, "POST", `/invoices/${d.id}/einvoice-check`, a.token, seenOf(d));
    expect(check.statusCode).toBe(200);
    expect(check.json()).toEqual({ route: "PLATEFORME", problems: [] });
    expect((await req(t, "GET", `/invoices/${d.id}`, a.token)).json()).toMatchObject({ status: "BROUILLON", number: null });
    const issued = await req(t, "POST", `/invoices/${d.id}/issue`, a.token, seenOf(d));
    expect(issued.json()).toMatchObject({ status: "EMISE", number: "F-2026-0001" });
    const rows = await outgoingRows(d.id);
    expect(rows.map((r) => r.state)).toEqual(["EN_ATTENTE"]);
    expect(t.queue.deposits).toEqual([{ orgId: a.orgId, outgoingId: rows[0]!.id }]);
    expect(locked).toEqual([]);
    expect((await req(t, "POST", `/invoices/${d.id}/einvoice/send`, a.token)).json()).toEqual({ error: "EN_COURS" });
  });

  it("vérification refusée : raisons en clair, rien d'émis ; plateforme en panne → à vérifier, émission permise", async () => {
    const t = server();
    const a = await ready(t);
    const d = await draft(t, a.token, a.clientId);
    t.platform.rejectNext(["[BR-CO-15] Invoice total amount with VAT = total without VAT + VAT", "[BR-FR-10] legal registration identifier"]);
    expect((await req(t, "POST", `/invoices/${d.id}/einvoice-check`, a.token, seenOf(d))).json()).toEqual({
      route: "PLATEFORME",
      problems: ["Les totaux de la facture ne tombent pas juste.", "Le numéro SIREN du client n'est pas reconnu."],
    });
    t.platform.failNext("validate", "INDISPONIBLE");
    expect((await req(t, "POST", `/invoices/${d.id}/einvoice-check`, a.token, seenOf(d))).json()).toEqual({ route: "A_VERIFIER", problems: [] });
    // Toujours le premier numéro : les essais n'ont rien consommé.
    expect((await req(t, "POST", `/invoices/${d.id}/issue`, a.token, seenOf(d))).json()).toMatchObject({ number: "F-2026-0001" });
  });

  it("client hors annuaire ou particulier → par email, rien en file ; non branché → email", async () => {
    const t = server();
    const a = await ready(t);
    t.platform.inactiveSirens.add("404833048");
    const d = await draft(t, a.token, a.clientId);
    expect((await req(t, "POST", `/invoices/${d.id}/einvoice-check`, a.token, seenOf(d))).json()).toEqual({ route: "EMAIL", problems: [] });
    await req(t, "POST", `/invoices/${d.id}/issue`, a.token, seenOf(d));
    expect(await outgoingRows(d.id)).toHaveLength(0);
    expect((await req(t, "POST", `/invoices/${d.id}/einvoice/send`, a.token)).json()).toEqual({ error: "CLIENT_HORS_ANNUAIRE" });

    const b = await ready(t, { clientSiren: null });
    const d2 = await draft(t, b.token, b.clientId);
    expect((await req(t, "POST", `/invoices/${d2.id}/einvoice-check`, b.token, seenOf(d2))).json()).toEqual({ route: "EMAIL", problems: [] });

    const c = await ready(t, { connect: false });
    const d3 = await draft(t, c.token, c.clientId);
    expect((await req(t, "POST", `/invoices/${d3.id}/einvoice-check`, c.token, seenOf(d3))).json()).toEqual({ route: "EMAIL", problems: [] });
    await req(t, "POST", `/invoices/${d3.id}/issue`, c.token, seenOf(d3));
    expect((await req(t, "POST", `/invoices/${d3.id}/einvoice/send`, c.token)).json()).toEqual({ error: "NON_BRANCHEE" });
    expect(t.platform.calls.validate).toBe(0);
  });

  it("annuaire en panne à l'émission → facture émise, « pas envoyée » ; puis « Envoyer par la plateforme » → en file", async () => {
    const t = server();
    const a = await ready(t);
    const d = await draft(t, a.token, a.clientId);
    t.platform.failNext("directoryActive", "INDISPONIBLE");
    expect((await req(t, "POST", `/invoices/${d.id}/issue`, a.token, seenOf(d))).json()).toMatchObject({ status: "EMISE" });
    expect((await outgoingRows(d.id)).map((r) => [r.state, r.failure])).toEqual([["PAS_ENVOYEE", "La plateforme n'a pas répondu au moment de l'émission."]]);
    expect(t.queue.deposits).toEqual([]);
    const sent = await req(t, "POST", `/invoices/${d.id}/einvoice/send`, a.token);
    expect(sent.statusCode).toBe(202);
    const rows = await outgoingRows(d.id);
    expect(rows.map((r) => r.state)).toEqual(["PAS_ENVOYEE", "EN_ATTENTE"]);
    expect(t.queue.deposits).toEqual([{ orgId: a.orgId, outgoingId: rows[1]!.id }]);
  });

  it("file injoignable à l'émission : la facture est émise et le dépôt reste en attente (repris à la lecture)", async () => {
    const t = server();
    const a = await ready(t);
    const d = await draft(t, a.token, a.clientId);
    t.queue.failNext();
    const r = await req(t, "POST", `/invoices/${d.id}/issue`, a.token, seenOf(d));
    expect(r.statusCode).toBe(200);
    expect((await outgoingRows(d.id)).map((x) => x.state)).toEqual(["EN_ATTENTE"]);
  });

  it("le salarié reçoit 403 sur les nouvelles routes", async () => {
    const t = server();
    const a = await ready(t);
    const d = await draft(t, a.token, a.clientId);
    const fieldCode = (await req(t, "POST", "/team/field-users", a.token, { displayName: "Léa" })).json().code as string;
    const field = (await t.server.inject({ method: "POST", url: "/auth/pair", payload: { code: fieldCode } })).json().token as string;
    expect((await req(t, "POST", `/invoices/${d.id}/einvoice-check`, field, seenOf(d))).statusCode).toBe(403);
    expect((await req(t, "POST", `/invoices/${d.id}/einvoice/send`, field)).statusCode).toBe(403);
  });
});
