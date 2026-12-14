import { createHash } from "node:crypto";
import { getConnection, listOrgsToSync, listReceived, saveConnection, withOrgContext } from "@timbak/db";
import { appDb, ownerDb, seedOrg, type SeededOrg } from "@timbak/db/testing";
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { createFakeEInvoicePlatform, type FakeEInvoicePlatform, type PlatformTokens } from "../providers/einvoice.js";
import { syncOrg } from "./sync.js";
import { openTokens, sealTokens } from "./tokens.js";

/*
 * T2.4 étape 3a (ADR-032) — lecture planifiée : pages jusqu'à épuisement, reprise sans doublon, jeton renouvelé une
 * seule fois même si la lecture planifiée et [Actualiser] partent ensemble (jeton de renouvellement à usage unique).
 */
const app = appDb();
const owner = ownerDb();
afterAll(async () => {
  await app.close();
  await owner.close();
});
const KEY = Buffer.alloc(32, 4);
let sirenSeq = 500_000_000 + Math.floor(Math.random() * 400_000) * 1000;
const admin = (o: SeededOrg) => ({ orgId: o.orgId, userId: o.adminId, role: "ADMIN" as const });

async function connected(label: string, opts: { expired?: boolean; state?: "ACTIF" | "EN_VERIFICATION" | "NON_INSCRIT"; activatedAt?: Date } = {}) {
  const fake = createFakeEInvoicePlatform();
  const o = await seedOrg(owner, label);
  const siren = String(++sirenSeq);
  const verifier = "v".repeat(43);
  const url = new URL(fake.authorizeUrl({ state: "s", codeChallenge: createHash("sha256").update(verifier).digest("base64url"), email: "a@b.fr", siren }), "http://x");
  const t = (await fake.exchangeCode(url.searchParams.get("code")!, verifier)) as PlatformTokens;
  const tokens = opts.expired ? { ...t, accessExpiresAt: new Date(Date.now() - 60_000).toISOString() } : t;
  const now = opts.activatedAt ?? new Date(Date.now() - 60 * 60_000);
  await withOrgContext(app.db, admin(o), (tx) => saveConnection(tx, { siren, env: "SANDBOX", platformCompanyId: 1, sealedToken: sealTokens(tokens, KEY, o.orgId), state: opts.state ?? "ACTIF", now }));
  return { o, fake };
}
const deps = (fake: FakeEInvoicePlatform) => ({ db: app.db, platform: fake, tokenKey: KEY, now: () => new Date() });
const en = (n: number) => ({
  number: `F-${n}`,
  type_code: 380,
  currency_code: "EUR",
  seller: { name: "Leroy Pro" },
  totals: { total_without_vat: "10.00", total_vat_amount: "2.00", total_with_vat: "12.00" },
  vat_break_down: [{ vat_category_rate: "20.00", vat_category_taxable_amount: "10.00", vat_category_tax_amount: "2.00" }],
});
const count = async (o: SeededOrg) => (await owner.db.execute<{ n: number }>(sql`select count(*)::int as n from received_invoices where organization_id = ${o.orgId}`))[0]!.n;
const files = async (o: SeededOrg) => (await owner.db.execute<{ n: number }>(sql`select count(*)::int as n from received_invoice_files where organization_id = ${o.orgId} and kind = 'ORIGINAL'`))[0]!.n;
const conn = (o: SeededOrg) => withOrgContext(app.db, admin(o), (tx) => getConnection(tx));

describe("lecture des factures reçues", () => {
  it("250 factures → 3 pages, curseur final juste, synchro notée ; deuxième passage sans rien de neuf", async () => {
    const { o, fake } = await connected("SyncPages");
    for (let i = 1; i <= 250; i++) fake.addIncoming(en(i));
    expect(await syncOrg(deps(fake), o.orgId)).toEqual({ invoices: 250, events: 0 });
    expect(fake.calls.listIncoming).toBe(3);
    expect(fake.calls.file).toBe(500);
    expect(await count(o)).toBe(250);
    expect(await conn(o)).toMatchObject({ invoiceCursor: 250 });
    expect((await conn(o))!.lastSyncAt).not.toBeNull();
    expect(await syncOrg(deps(fake), o.orgId)).toEqual({ invoices: 0, events: 0 });
  });
  it("fichier en panne → facture gardée sans document, lecture poursuivie ; document repris au passage suivant (Review Focus 3)", async () => {
    const { o, fake } = await connected("SyncResume");
    for (let i = 1; i <= 150; i++) fake.addIncoming(en(i));
    const file = fake.file.bind(fake);
    let down = true;
    fake.file = async (t, id, kind) => (down && id === 120 ? { error: "INDISPONIBLE" } : file(t, id, kind));
    expect(await syncOrg(deps(fake), o.orgId)).toEqual({ invoices: 150, events: 0 });
    expect(await count(o)).toBe(150);
    expect(await conn(o)).toMatchObject({ invoiceCursor: 150 });
    expect(await files(o)).toBe(149);
    down = false;
    expect(await syncOrg(deps(fake), o.orgId)).toEqual({ invoices: 0, events: 0 });
    expect(await files(o)).toBe(150);
  });
  it("factures reçues avant l'activation → historique ANCIENNE ; statuts lus appliqués", async () => {
    const { o, fake } = await connected("SyncOld", { activatedAt: new Date(Date.now() + 60_000) });
    const id = fake.addIncoming(en(1));
    fake.addEvent(id, "fr:212");
    expect(await syncOrg(deps(fake), o.orgId)).toEqual({ invoices: 1, events: 1 });
    expect((await withOrgContext(app.db, admin(o), (tx) => listReceived(tx)))[0]!.state).toBe("PAYEE");
  });
  it("fichier d'origine refusé (trop gros, vide…) → facture gardée quand même ; lisible refusé → l'origine sert de lisible", async () => {
    const { o, fake } = await connected("SyncBig");
    fake.addIncoming(en(1));
    fake.addIncoming(en(2));
    const file = fake.file.bind(fake);
    fake.file = async (t, id, kind) => (id === 1 && kind === "ORIGINAL" ? { error: "REFUSE" } : id === 2 && kind === "LISIBLE" ? { error: "REFUSE" } : file(t, id, kind));
    expect(await syncOrg(deps(fake), o.orgId)).toEqual({ invoices: 2, events: 0 });
    expect(await conn(o)).toMatchObject({ invoiceCursor: 2 });
    expect(await files(o)).toBe(1);
  });
  it("jeton d'accès qui expire pendant une longue lecture → renouvelé en route, jamais « à reconnecter »", async () => {
    const { o, fake } = await connected("SyncLong");
    for (let i = 1; i <= 40; i++) fake.addIncoming(en(i));
    let clock = Date.now();
    const file = fake.file.bind(fake);
    // Chaque fichier prend « 1 minute » ; un jeton expiré est refusé comme chez la plateforme.
    fake.file = async (t, id, kind) => {
      clock += 60_000;
      return new Date(t.accessExpiresAt).getTime() < clock ? { error: "NON_AUTORISE" } : file(t, id, kind);
    };
    const refresh = fake.refresh.bind(fake);
    fake.refresh = async (t) => {
      const n = await refresh(t);
      return "error" in n ? n : { ...n, accessExpiresAt: new Date(clock + 30 * 60_000).toISOString() };
    };
    const r = await syncOrg({ ...deps(fake), now: () => new Date(clock) }, o.orgId);
    expect(r).toEqual({ invoices: 40, events: 0 });
    expect(await conn(o)).toMatchObject({ state: "ACTIF" });
    expect(fake.calls.refresh).toBeGreaterThanOrEqual(2);
  });
  it("vieille lecture refusée après un rebranchement → le nouveau branchement n'est pas touché", async () => {
    const { o, fake } = await connected("SyncStale");
    const list = fake.listIncoming.bind(fake);
    fake.listIncoming = async (t, after, limit) => {
      // Pendant la lecture : le dirigeant débranche puis rebranche (nouveau jeton) ; l'ancien jeton est refusé.
      const fresh = sealTokens({ accessToken: "fake-a.999999999.9", refreshToken: "fake-r.999999999.9.z", accessExpiresAt: new Date(Date.now() + 3_600_000).toISOString() }, KEY, o.orgId);
      await owner.db.execute(sql`update einvoice_connections set token_ciphertext = ${fresh} where organization_id = ${o.orgId}`);
      void list;
      return { error: "NON_AUTORISE" };
    };
    expect(await syncOrg(deps(fake), o.orgId)).toEqual({ error: "NON_AUTORISE" });
    expect(await conn(o)).toMatchObject({ state: "ACTIF" });
  });
  it("données étranges : facture gardée, montants à vérifier, jamais de plantage", async () => {
    const { o, fake } = await connected("SyncOdd");
    fake.addIncoming({ number: 42, totals: { total_with_vat: "12.345" }, currency_code: "USD", seller: { name: "\u0007" } });
    fake.addIncoming(null);
    expect(await syncOrg(deps(fake), o.orgId)).toEqual({ invoices: 2, events: 0 });
    const list = await withOrgContext(app.db, admin(o), (tx) => listReceived(tx));
    expect(list.every((x) => x.amountsToCheck)).toBe(true);
  });
  it("jeton refusé → à reconnecter, plus lue ensuite", async () => {
    const { o, fake } = await connected("SyncAuth");
    fake.failNext("listIncoming", "NON_AUTORISE");
    expect(await syncOrg(deps(fake), o.orgId)).toEqual({ error: "NON_AUTORISE" });
    expect(await conn(o)).toMatchObject({ state: "A_RECONNECTER" });
    expect(await listOrgsToSync(app.db)).not.toContain(o.orgId);
    expect(await syncOrg(deps(fake), o.orgId)).toEqual({ error: "AUCUNE" });
  });
  it("lecture planifiée et [Actualiser] ensemble → une seule lecture, un seul renouvellement de jeton, nouveau jeton gardé", async () => {
    const { o, fake } = await connected("SyncRace", { expired: true });
    fake.addIncoming(en(1));
    const refresh = fake.refresh.bind(fake);
    fake.refresh = async (t) => {
      await new Promise((r) => setTimeout(r, 80));
      return refresh(t);
    };
    const rs = await Promise.all([syncOrg(deps(fake), o.orgId), syncOrg(deps(fake), o.orgId)]);
    expect(rs).toContainEqual({ error: "OCCUPE" });
    expect(rs).toContainEqual({ invoices: 1, events: 0 });
    expect(fake.calls.refresh).toBe(1);
    // Le jeton renouvellé est bien celui gardé : une lecture suivante (jeton expiré à nouveau) le renouvelle sans refus.
    const sealed = (await owner.db.execute<{ t: Buffer }>(sql`select token_ciphertext as t from einvoice_connections where organization_id = ${o.orgId}`))[0]!.t;
    const kept = openTokens(sealed, KEY, o.orgId)!;
    await owner.db.execute(sql`update einvoice_connections set token_ciphertext = ${sealTokens({ ...kept, accessExpiresAt: new Date(0).toISOString() }, KEY, o.orgId)} where organization_id = ${o.orgId}`);
    expect(await syncOrg(deps(fake), o.orgId)).toEqual({ invoices: 0, events: 0 });
    expect(fake.calls.refresh).toBe(2);
  });
  it("vérification en cours → attend ; vérifiée → inscription à l'annuaire puis lecture", async () => {
    const { o, fake } = await connected("SyncVerif", { state: "EN_VERIFICATION" });
    fake.verification = "EN_COURS";
    fake.addIncoming(en(1));
    expect(await syncOrg(deps(fake), o.orgId)).toEqual({ invoices: 0, events: 0 });
    expect(await conn(o)).toMatchObject({ state: "EN_VERIFICATION" });
    fake.verification = "VERIFIEE";
    expect(await syncOrg(deps(fake), o.orgId)).toEqual({ invoices: 1, events: 0 });
    expect(await conn(o)).toMatchObject({ state: "ACTIF" });
    expect(fake.registered).toHaveLength(1);
  });
});
