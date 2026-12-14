import { organizations } from "@timbak/db";
import { appDb, ownerDb } from "@timbak/db/testing";
import { einvoiceStatusSchema } from "@timbak/shared";
import { eq, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { createMemoryEinvoiceQueue } from "../einvoice/bull-einvoice.js";
import { withOrgSyncLock } from "../einvoice/tokens.js";
import { createFakeEInvoicePlatform, type FakeEInvoicePlatform } from "../providers/einvoice.js";
import { testServer } from "../test-support.js";

/*
 * T2.4 étape 3a (ADR-032) — routes d'activation des factures électroniques : dirigeant seulement, lien vers
 * l'inscription fabriqué sous verrou, retour d'inscription public à usage unique, jamais journalisé.
 */
const app = appDb();
const owner = ownerDb();
afterAll(async () => {
  await app.close();
  await owner.close();
});

const KEY = Buffer.alloc(32, 9);
type T = ReturnType<typeof server>;
const server = (platform: FakeEInvoicePlatform | null = createFakeEInvoicePlatform(), dailyActivations = 10_000, queue = createMemoryEinvoiceQueue()) =>
  Object.assign(testServer(app.db, new Date(), { einvoice: { platform, tokenKey: KEY, dailyActivations, queue } }), { queue });
const req = (t: T, method: "GET" | "POST", url: string, token: string, payload?: object) =>
  t.server.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}) });

let sirenSeq = 400_000_000 + Math.floor(Math.random() * 500_000) * 1000;
/** SIRET valide (clé de Luhn) d'un SIREN nouveau à chaque appel. */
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

async function newAdmin(t: T, o: { siret?: string | null; origin?: "SIRENE" | "MANUAL" } = {}) {
  const email = `fact-elec-${crypto.randomUUID().slice(0, 8)}@exemple.fr`;
  const before = t.email.sent.length;
  await t.server.inject({ method: "POST", url: "/auth/signup", payload: { organizationName: "Nom provisoire", displayName: "Paul", email } });
  const code = (await t.waitForEmails(before + 1)).at(-1)!.code;
  const token = (await t.server.inject({ method: "POST", url: "/auth/login/verify", payload: { email, code } })).json().token as string;
  const orgId = (await req(t, "GET", "/me", token)).json().organization.id as string;
  const siret = o.siret === undefined ? newSiret() : o.siret;
  await owner.db.update(organizations).set({ siret, identitySource: o.origin ?? "SIRENE" }).where(eq(organizations.id, orgId));
  return { token, orgId, email, siren: siret?.slice(0, 9) ?? null };
}
async function newField(t: T, admin: string) {
  const code = (await req(t, "POST", "/team/field-users", admin, { displayName: "Léa" })).json().code as string;
  return (await t.server.inject({ method: "POST", url: "/auth/pair", payload: { code } })).json().token as string;
}
/** Suit l'adresse rendue jusqu'au retour d'inscription (faux fournisseur : adresse de cette API). */
async function activate(t: T, token: string) {
  const r = await req(t, "POST", "/einvoice/activation", token);
  expect(r.statusCode).toBe(200);
  const url = new URL(r.json().url as string);
  return { url, back: () => t.server.inject({ method: "GET", url: url.pathname + url.search, remoteAddress: `10.0.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` }) };
}
const status = async (t: T, token: string) => einvoiceStatusSchema.parse((await req(t, "GET", "/einvoice/status", token)).json());
const connRow = async (orgId: string) => (await owner.db.execute<{ state: string; token: boolean }>(sql`select state, token_ciphertext is not null as token from einvoice_connections where organization_id = ${orgId}`))[0] ?? null;

describe("activation des factures électroniques", () => {
  it("parcours complet : lien, retour, branchement actif inscrit à l'annuaire ; aucun jeton renvoyé ni journalisé", async () => {
    const fake = createFakeEInvoicePlatform();
    const t = server(fake);
    const a = await newAdmin(t);
    expect(await status(t, a.token)).toMatchObject({ state: "AUCUN", canActivate: true, blockedReason: null });
    const { url, back } = await activate(t, a.token);
    expect(url.pathname).toBe("/einvoice/callback");
    const page = await back();
    expect(page.statusCode).toBe(200);
    expect(page.headers["content-type"]).toContain("text/html");
    expect(page.body).toContain("C'est fait");
    expect(await status(t, a.token)).toMatchObject({ state: "ACTIF", canActivate: false, toReview: 0 });
    expect(fake.registered).toEqual([a.siren]);
    expect(await connRow(a.orgId)).toEqual({ state: "ACTIF", token: true });
    const all = t.logs.join("\n");
    expect(all).toContain("/einvoice/callback");
    expect(all).not.toContain(url.searchParams.get("state")!);
    expect(all).not.toContain(url.searchParams.get("code")!);
    expect(all).not.toMatch(/fake-[ar]\./);
    expect(JSON.stringify(await status(t, a.token))).not.toMatch(/fake-[ar]\./);
    expect(await countAudit(a.orgId, "EINVOICE_CONNECTED")).toBe(1);
  });
  it("entreprise saisie à la main avec un SIRET valide → activation possible ; sans SIRET → SIRET_A_COMPLETER", async () => {
    const t = server();
    const manual = await newAdmin(t, { origin: "MANUAL" });
    expect(await status(t, manual.token)).toMatchObject({ canActivate: true });
    const none = await newAdmin(t, { siret: null, origin: "MANUAL" });
    expect(await status(t, none.token)).toMatchObject({ canActivate: false, blockedReason: "SIRET_A_COMPLETER" });
    expect((await req(t, "POST", "/einvoice/activation", none.token)).json()).toEqual({ error: "SIRET_A_COMPLETER" });
  });
  it("Review Focus 1 : deux demandes parallèles → un seul lien ; plafond global → 409", async () => {
    const t = server();
    const a = await newAdmin(t);
    const rs = await Promise.all([req(t, "POST", "/einvoice/activation", a.token), req(t, "POST", "/einvoice/activation", a.token)]);
    expect(rs.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect(rs.find((r) => r.statusCode === 409)!.json()).toEqual({ error: "ACTIVATION_EN_COURS" });
    const capped = server(createFakeEInvoicePlatform(), 0);
    const b = await newAdmin(capped);
    expect((await req(capped, "POST", "/einvoice/activation", b.token)).json()).toEqual({ error: "PLAFOND_DU_JOUR" });
  });
  it("Review Focus 2 : retour rejoué, inconnu, ou après déconnexion → page d'erreur, rien gardé, aucun échange", async () => {
    const fake = createFakeEInvoicePlatform();
    const t = server(fake);
    const a = await newAdmin(t);
    const { back, url } = await activate(t, a.token);
    expect((await back()).statusCode).toBe(200);
    const replay = await back();
    expect(replay.statusCode).toBe(400);
    expect(replay.body).toContain("plus valable");
    expect(fake.calls.exchangeCode).toBe(1);
    const forged = await t.server.inject({ method: "GET", url: `/einvoice/callback?code=${url.searchParams.get("code")}&state=${"A".repeat(43)}` });
    expect(forged.statusCode).toBe(400);
    expect((await t.server.inject({ method: "GET", url: "/einvoice/callback?state=court" })).statusCode).toBe(400);
    expect(fake.calls.exchangeCode).toBe(1);

    const b = await newAdmin(t);
    const second = await activate(t, b.token);
    await req(t, "POST", "/auth/logout", b.token);
    expect((await second.back()).statusCode).toBe(400);
    expect(await connRow(b.orgId)).toBeNull();
    expect(fake.calls.exchangeCode).toBe(1);
  });
  it("retour : 11e appel en une minute depuis la même adresse → 429", async () => {
    const t = server();
    const codes: number[] = [];
    for (let i = 0; i < 11; i++) codes.push((await t.server.inject({ method: "GET", url: `/einvoice/callback?state=${"B".repeat(43)}`, remoteAddress: "10.9.9.9" })).statusCode);
    expect(codes.slice(0, 10).every((c) => c === 400)).toBe(true);
    expect(codes[10]).toBe(429);
  });
  it("compte de la plateforme d'une autre entreprise (autre SIREN) → rien gardé, jeton révoqué", async () => {
    const fake = createFakeEInvoicePlatform();
    const t = server(fake);
    const a = await newAdmin(t);
    const { url } = await activate(t, a.token);
    const other = `fake.999999999.${url.searchParams.get("code")!.split(".")[2]}`;
    const r = await t.server.inject({ method: "GET", url: `/einvoice/callback?code=${other}&state=${url.searchParams.get("state")}` });
    expect(r.statusCode).toBe(409);
    expect(r.body).toContain("autre entreprise");
    expect(await connRow(a.orgId)).toBeNull();
    expect(fake.calls.revoke).toBe(1);
  });
  it("vérification en cours → EN_VERIFICATION ; annuaire chez une autre plateforme → NON_INSCRIT puis « Les recevoir ici »", async () => {
    const fake = createFakeEInvoicePlatform();
    const t = server(fake);
    fake.verification = "EN_COURS";
    const a = await newAdmin(t);
    await (await activate(t, a.token)).back();
    expect(await status(t, a.token)).toMatchObject({ state: "EN_VERIFICATION" });
    fake.verification = "VERIFIEE";
    fake.owner = "AUTRE";
    const b = await newAdmin(t);
    const page = await (await activate(t, b.token)).back();
    expect(page.body).toContain("autre plateforme");
    expect(await status(t, b.token)).toMatchObject({ state: "NON_INSCRIT" });
    expect((await req(t, "POST", "/einvoice/directory", b.token)).statusCode).toBe(204);
    expect(await status(t, b.token)).toMatchObject({ state: "ACTIF" });
    expect((await req(t, "POST", "/einvoice/directory", b.token)).statusCode).toBe(409);
  });
  it("débrancher : jeton effacé et révoqué, SIREN gardé ; une autre entreprise au même SIREN est refusée", async () => {
    const fake = createFakeEInvoicePlatform();
    const t = server(fake);
    const a = await newAdmin(t);
    await (await activate(t, a.token)).back();
    expect((await req(t, "POST", "/einvoice/disconnect", a.token)).statusCode).toBe(204);
    expect(await connRow(a.orgId)).toEqual({ state: "DEBRANCHE", token: false });
    expect(fake.calls.revoke).toBe(1);
    expect(await countAudit(a.orgId, "EINVOICE_DISCONNECTED")).toBe(1);
    const b = await newAdmin(t);
    const siret = (await owner.db.select({ s: organizations.siret }).from(organizations).where(eq(organizations.id, a.orgId)))[0]!.s;
    await owner.db.update(organizations).set({ siret }).where(eq(organizations.id, b.orgId));
    expect((await req(t, "POST", "/einvoice/activation", b.token)).json()).toEqual({ error: "DEJA_ACTIVE_AILLEURS" });
    expect((await req(t, "POST", "/einvoice/activation", a.token)).statusCode).toBe(200);
  });
  it("débrancher pendant une lecture → refusé (409), jamais de jeton renouvelé laissé sans révocation ; possible ensuite", async () => {
    const fake = createFakeEInvoicePlatform();
    const t = server(fake);
    const a = await newAdmin(t);
    await (await activate(t, a.token)).back();
    let release!: () => void;
    const held = withOrgSyncLock(app.db, a.orgId, () => new Promise<void>((r) => (release = r)));
    await new Promise((r) => setTimeout(r, 50));
    expect((await req(t, "POST", "/einvoice/disconnect", a.token)).json()).toEqual({ error: "OCCUPE" });
    expect(await connRow(a.orgId)).toMatchObject({ state: "ACTIF" });
    release();
    await held;
    expect((await req(t, "POST", "/einvoice/disconnect", a.token)).statusCode).toBe(204);
  });
  it("[Actualiser] : lecture mise en file (une première au branchement), une fois par minute au plus", async () => {
    const t = server();
    const a = await newAdmin(t);
    expect((await req(t, "POST", "/einvoice/refresh", a.token)).statusCode).toBe(409);
    await (await activate(t, a.token)).back();
    expect(t.queue.syncs).toEqual([a.orgId]);
    t.queue.syncs.length = 0;
    expect((await req(t, "POST", "/einvoice/refresh", a.token)).statusCode).toBe(202);
    expect(t.queue.syncs).toEqual([a.orgId]);
    expect((await req(t, "POST", "/einvoice/refresh", a.token)).json()).toEqual({ error: "TROP_TOT" });
    t.clock.now = new Date(t.clock.now.getTime() + 61_000);
    t.queue.failNext();
    expect((await req(t, "POST", "/einvoice/refresh", a.token)).statusCode).toBe(503);
  });
  it("salarié : 403 partout ; fonction coupée : état indisponible, activation refusée", async () => {
    const t = server();
    const a = await newAdmin(t);
    const f = await newField(t, a.token);
    for (const [m, u] of [["GET", "/einvoice/status"], ["POST", "/einvoice/activation"], ["POST", "/einvoice/directory"], ["POST", "/einvoice/refresh"], ["POST", "/einvoice/disconnect"]] as const) {
      expect((await req(t, m, u, f)).statusCode).toBe(403);
    }
    const off = server(null);
    const b = await newAdmin(off);
    expect(await status(off, b.token)).toMatchObject({ canActivate: false, blockedReason: "INDISPONIBLE" });
    expect((await req(off, "POST", "/einvoice/activation", b.token)).statusCode).toBe(409);
  });
});

async function countAudit(orgId: string, action: string): Promise<number> {
  const r = await owner.db.execute<{ n: number }>(sql`select count(*)::int as n from audit_logs where organization_id = ${orgId} and action = ${action}::audit_action`);
  return r[0]!.n;
}
