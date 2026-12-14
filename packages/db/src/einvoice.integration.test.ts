import { createHash } from "node:crypto";
import type { ReceivedInvoiceFields } from "@timbak/shared";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  cancelStatusRequest,
  consumeActivationLink,
  countToReview,
  disconnectConnection,
  getConnection,
  getReceived,
  getReceivedFile,
  ingestEvents,
  ingestReceived,
  listReceived,
  loadStatusRequest,
  markSynced,
  requestStatus,
  requestSync,
  saveConnection,
  settleStatusRequest,
  startActivation,
  unblockStatusRequest,
  type IncomingItem,
} from "./einvoice.js";
import { withOrgContext, type OrgContext } from "./org-context.js";
import { appDb, countAs, ownerDb, seedOrg, type SeededOrg } from "./test-helpers.js";

/*
 * T2.4 étape 3a (ADR-032) — accès base des factures électroniques : verrou du contrôle d'identité (une activation
 * vivante par SIREN dans tout Timbak), retour d'inscription à usage unique, réception idempotente avec curseur
 * avancé dans la même transaction, statuts lus et demandes d'envoi.
 */
const owner = ownerDb();
const app = appDb();
const admin = (o: SeededOrg): OrgContext => ({ orgId: o.orgId, userId: o.adminId, role: "ADMIN" });
const asAdmin = <T>(o: SeededOrg, fn: Parameters<typeof withOrgContext<T>>[2]) => withOrgContext<T>(app.db, admin(o), fn);

let sirenSeq = 300_000_000 + Math.floor(Math.random() * 600_000) * 1000;
const newSiren = () => String(++sirenSeq);
const hex = () => createHash("sha256").update(crypto.randomUUID()).digest("hex");
const SEALED = new Uint8Array(40).fill(3);
const NOW = new Date();
const DAY = new Date(NOW.getTime() - 60 * 60_000);

async function newSession(o: SeededOrg, revoked = false): Promise<string> {
  const r = await owner.db.execute<{ id: string }>(sql`insert into sessions (organization_id, user_id, token_hash, expires_at, revoked_at)
    values (${o.orgId}, ${o.adminId}, decode(${hex()}, 'hex'), now() + interval '1 day', ${revoked ? sql`now()` : null}) returning id`);
  return r[0]!.id;
}
async function start(o: SeededOrg, siren: string, extra: { stateHash?: string; sessionId?: string; globalCap?: number } = {}) {
  return startActivation(app.db, admin(o), {
    siren,
    stateHash: extra.stateHash ?? hex(),
    sealedVerifier: SEALED,
    sessionId: extra.sessionId ?? (await newSession(o)),
    now: NOW,
    dayStart: DAY,
    globalCap: extra.globalCap ?? 10_000,
  });
}
async function connect(o: SeededOrg, siren: string) {
  await asAdmin(o, (tx) => saveConnection(tx, { siren, env: "SANDBOX", platformCompanyId: 42, sealedToken: SEALED, state: "ACTIF", now: NOW }));
}

const fields = (patch: Partial<ReceivedInvoiceFields> = {}): ReceivedInvoiceFields => ({
  sellerName: "Leroy Pro",
  sellerSiren: "732829320",
  number: "F2026-1182",
  issueDate: "2026-12-12",
  dueDate: "2027-01-11",
  currency: "EUR",
  isCreditNote: false,
  totalHtCents: 104500,
  totalVatCents: 20900,
  totalTtcCents: 125400,
  vat: [{ rateBp: 2000, baseCents: 104500, vatCents: 20900 }],
  amountsToCheck: false,
  ...patch,
});
const PDF = new TextEncoder().encode("%PDF-1.4 facture");
const item = (id: number, patch: Partial<IncomingItem> = {}): IncomingItem => ({
  platformInvoiceId: id,
  receivedAt: new Date(NOW.getTime() + id * 1000).toISOString(),
  fields: fields({ number: `F-${id}` }),
  original: { bytes: new TextEncoder().encode(`<xml>${id}</xml>`), mediaType: "application/xml" },
  readable: { bytes: PDF, mediaType: "application/pdf" },
  ...patch,
});

let A: SeededOrg;
let B: SeededOrg;
beforeAll(async () => {
  A = await seedOrg(owner, "EinvA");
  B = await seedOrg(owner, "EinvB");
});
afterAll(async () => {
  await app.close();
  await owner.close();
});

describe("activation : verrou du contrôle d'identité", () => {
  it("deux clics simultanés dans la même entreprise → un seul lien", async () => {
    const o = await seedOrg(owner, "EinvDouble");
    const siren = newSiren();
    const [r1, r2] = await Promise.all([start(o, siren), start(o, siren)]);
    expect([r1, r2].filter((r) => r.ok)).toHaveLength(1);
    expect([r1, r2].find((r) => !r.ok)).toEqual({ ok: false, reason: "ACTIVATION_EN_COURS" });
    expect(await countAs(owner, "einvoice_activation_links", `organization_id = '${o.orgId}'`)).toBe(1);
    expect(await countAs(owner, "audit_logs", `organization_id = '${o.orgId}' and action = 'EINVOICE_ACTIVATION_STARTED'`)).toBe(1);
    expect(await countAs(owner, "audit_logs", `organization_id = '${o.orgId}' and action = 'EINVOICE_ACTIVATION_REFUSED'`)).toBe(1);
  });
  it("deux entreprises Timbak au même SIREN en même temps → un seul lien", async () => {
    const o1 = await seedOrg(owner, "EinvSame1");
    const o2 = await seedOrg(owner, "EinvSame2");
    const siren = newSiren();
    const rs = await Promise.all([start(o1, siren), start(o2, siren)]);
    expect(rs.filter((r) => r.ok)).toHaveLength(1);
    expect(rs.find((r) => !r.ok)).toEqual({ ok: false, reason: "DEJA_ACTIVE_AILLEURS" });
    expect(await countAs(owner, "einvoice_activation_links", `siren = '${siren}'`)).toBe(1);
  });
  it("SIREN branché ou débranché dans une autre entreprise → DEJA_ACTIVE_AILLEURS", async () => {
    const o1 = await seedOrg(owner, "EinvTaken1");
    const o2 = await seedOrg(owner, "EinvTaken2");
    const siren = newSiren();
    await connect(o1, siren);
    expect(await start(o2, siren)).toEqual({ ok: false, reason: "DEJA_ACTIVE_AILLEURS" });
    await asAdmin(o1, (tx) => disconnectConnection(tx, NOW));
    expect(await start(o2, siren)).toEqual({ ok: false, reason: "DEJA_ACTIVE_AILLEURS" });
  });
  it("SIRET corrigé après un branchement → aucun lien (le contrôle d'identité payé échouerait au retour)", async () => {
    const o = await seedOrg(owner, "EinvSiretChange");
    const siren = newSiren();
    await connect(o, siren);
    await owner.db.execute(sql`update einvoice_connections set state = 'A_RECONNECTER' where organization_id = ${o.orgId}`);
    expect(await start(o, newSiren())).toEqual({ ok: false, reason: "SIRET_CHANGE" });
    await asAdmin(o, (tx) => disconnectConnection(tx, NOW));
    expect(await start(o, newSiren())).toEqual({ ok: false, reason: "SIRET_CHANGE" });
    expect(await start(o, siren)).toEqual({ ok: true });
  });
  it("branchement vivant → DEJA_ACTIVE ; à reconnecter → nouveau lien permis", async () => {
    const o = await seedOrg(owner, "EinvLive");
    const siren = newSiren();
    await connect(o, siren);
    expect(await start(o, siren)).toEqual({ ok: false, reason: "DEJA_ACTIVE" });
    await owner.db.execute(sql`update einvoice_connections set state = 'A_RECONNECTER' where organization_id = ${o.orgId}`);
    expect(await start(o, siren)).toEqual({ ok: true });
  });
  it("l'entreprise rebranche son propre SIREN débranché : même ligne, mêmes curseurs, date d'activation gardée", async () => {
    const o = await seedOrg(owner, "EinvRe");
    const siren = newSiren();
    await connect(o, siren);
    await ingestReceived(app.db, o.orgId, [item(1)], 1);
    const before = await asAdmin(o, (tx) => getConnection(tx));
    await asAdmin(o, (tx) => disconnectConnection(tx, NOW));
    const off = await asAdmin(o, (tx) => getConnection(tx));
    expect(off).toMatchObject({ state: "DEBRANCHE", hasToken: false, invoiceCursor: 1 });
    expect(await start(o, siren)).toEqual({ ok: true });
    await asAdmin(o, (tx) => saveConnection(tx, { siren, env: "SANDBOX", platformCompanyId: 42, sealedToken: SEALED, state: "ACTIF", now: new Date(NOW.getTime() + 60_000) }));
    const after = await asAdmin(o, (tx) => getConnection(tx));
    expect(after).toMatchObject({ id: before!.id, state: "ACTIF", hasToken: true, invoiceCursor: 1, activatedAt: before!.activatedAt });
    expect(await countAs(owner, "audit_logs", `organization_id = '${o.orgId}' and action = 'EINVOICE_DISCONNECTED'`)).toBe(1);
  });
  it("4e lien du jour refusé ; plafond global atteint refusé", async () => {
    const o = await seedOrg(owner, "EinvDay");
    const siren = newSiren();
    for (let i = 0; i < 3; i++) {
      expect(await start(o, siren)).toEqual({ ok: true });
      await owner.db.execute(sql`update einvoice_activation_links set used_at = now() where organization_id = ${o.orgId} and used_at is null`);
    }
    expect(await start(o, siren)).toEqual({ ok: false, reason: "TROP_D_ESSAIS" });
    const o2 = await seedOrg(owner, "EinvCap");
    expect(await start(o2, newSiren(), { globalCap: 1 })).toEqual({ ok: false, reason: "PLAFOND_DU_JOUR" });
  });
});

describe("retour d'inscription", () => {
  it("lien valable → consommé une seule fois, vérificateur rendu", async () => {
    const o = await seedOrg(owner, "EinvBack");
    const siren = newSiren();
    const stateHash = hex();
    await start(o, siren, { stateHash });
    const r = await consumeActivationLink(app.db, stateHash, NOW);
    expect(r).toEqual({ orgId: o.orgId, userId: o.adminId, siren, sealedVerifier: SEALED });
    expect(await consumeActivationLink(app.db, stateHash, NOW)).toBeNull();
  });
  it("inconnu, expiré ou session d'origine déconnectée → null", async () => {
    expect(await consumeActivationLink(app.db, hex(), NOW)).toBeNull();
    const o = await seedOrg(owner, "EinvExp");
    const s1 = hex();
    await start(o, newSiren(), { stateHash: s1 });
    expect(await consumeActivationLink(app.db, s1, new Date(NOW.getTime() + 11 * 60_000))).toBeNull();
    const o2 = await seedOrg(owner, "EinvRevoked");
    const s2 = hex();
    const sessionId = await newSession(o2);
    await start(o2, newSiren(), { stateHash: s2, sessionId });
    await owner.db.execute(sql`update sessions set revoked_at = now() where id = ${sessionId}`);
    expect(await consumeActivationLink(app.db, s2, NOW)).toBeNull();
  });
  it("une entreprise ne voit pas le lien d'une autre", async () => {
    const s = hex();
    await start(A, newSiren(), { stateHash: s });
    expect(await asAdmin(B, (tx) => tx.execute(sql`select 1 from einvoice_activation_links where state_hash = ${s}`))).toHaveLength(0);
  });
});

describe("réception", () => {
  it("ingestion : factures, fichiers, TVA ; lisible identique à l'origine non recopié ; curseur avancé", async () => {
    const o = await seedOrg(owner, "EinvIn");
    await connect(o, newSiren());
    const same = item(2, { original: { bytes: PDF, mediaType: "application/pdf" } });
    expect(await ingestReceived(app.db, o.orgId, [item(1), same], 2)).toEqual({ inserted: 2 });
    expect(await asAdmin(o, (tx) => getConnection(tx))).toMatchObject({ invoiceCursor: 2 });
    const list = await asAdmin(o, (tx) => listReceived(tx));
    expect(list.map((x) => [x.number, x.state, x.totalTtcCents])).toEqual([
      ["F-2", "A_REGARDER", 125400],
      ["F-1", "A_REGARDER", 125400],
    ]);
    const second = list[0]!;
    expect(await countAs(owner, "received_invoice_files", `invoice_id = '${second.id}' and kind = 'LISIBLE' and content is null`)).toBe(1);
    expect(await asAdmin(o, (tx) => getReceivedFile(tx, second.id, "LISIBLE"))).toEqual({ bytes: PDF, mediaType: "application/pdf" });
    const first = list[1]!;
    expect(await asAdmin(o, (tx) => getReceivedFile(tx, first.id, "LISIBLE"))).toEqual({ bytes: PDF, mediaType: "application/pdf" });
    expect(await asAdmin(o, (tx) => getReceivedFile(tx, first.id, "ORIGINAL"))).toMatchObject({ mediaType: "application/xml" });
    expect(await asAdmin(o, (tx) => getReceived(tx, first.id))).toMatchObject({ vat: [{ rateBp: 2000, baseCents: 104500, vatCents: 20900 }], sellerSiren: "732829320", canUnblock: false, request: null });
    expect(await asAdmin(o, (tx) => countToReview(tx))).toBe(2);
    expect(await asAdmin(B, (tx) => getReceived(tx, first.id))).toBeNull();
  });
  it("ingestion rejouée → aucun doublon, curseur jamais reculé", async () => {
    const o = await seedOrg(owner, "EinvReplay");
    await connect(o, newSiren());
    await ingestReceived(app.db, o.orgId, [item(1), item(2)], 2);
    expect(await ingestReceived(app.db, o.orgId, [item(2)], 2)).toEqual({ inserted: 0 });
    await ingestReceived(app.db, o.orgId, [], 1);
    expect(await countAs(owner, "received_invoices", `organization_id = '${o.orgId}'`)).toBe(2);
    expect(await countAs(owner, "received_invoice_files", `organization_id = '${o.orgId}'`)).toBe(4);
    expect(await asAdmin(o, (tx) => getConnection(tx))).toMatchObject({ invoiceCursor: 2 });
  });
  it("échec au milieu d'une page → rien gardé, curseur inchangé (Review Focus 3)", async () => {
    const o = await seedOrg(owner, "EinvFail");
    await connect(o, newSiren());
    await ingestReceived(app.db, o.orgId, [item(1)], 1);
    const bad = item(3, { original: { bytes: new Uint8Array(0), mediaType: "application/xml" } });
    await expect(ingestReceived(app.db, o.orgId, [item(2), bad], 3)).rejects.toThrow();
    expect(await countAs(owner, "received_invoices", `organization_id = '${o.orgId}'`)).toBe(1);
    expect(await asAdmin(o, (tx) => getConnection(tx))).toMatchObject({ invoiceCursor: 1 });
  });
  it("facture reçue avant l'activation → ANCIENNE (pas à regarder)", async () => {
    const o = await seedOrg(owner, "EinvOld");
    await connect(o, newSiren());
    await ingestReceived(app.db, o.orgId, [item(1, { receivedAt: new Date(NOW.getTime() - 86_400_000).toISOString() })], 1);
    expect((await asAdmin(o, (tx) => listReceived(tx)))[0]!.state).toBe("ANCIENNE");
    expect(await asAdmin(o, (tx) => countToReview(tx))).toBe(0);
  });
  it("statuts lus : fr:210 venu de l'extérieur → REFUSEE ; événement inconnu ignoré ; rejoué sans doublon ; curseur", async () => {
    const o = await seedOrg(owner, "EinvEv");
    await connect(o, newSiren());
    await ingestReceived(app.db, o.orgId, [item(10)], 10);
    const ev = [
      { platformEventId: 5, platformInvoiceId: 10, code: "fr:210", at: NOW.toISOString() },
      { platformEventId: 6, platformInvoiceId: 999, code: "fr:205", at: NOW.toISOString() },
    ];
    expect(await ingestEvents(app.db, o.orgId, ev, 6)).toEqual({ inserted: 1 });
    expect(await ingestEvents(app.db, o.orgId, ev, 6)).toEqual({ inserted: 0 });
    expect((await asAdmin(o, (tx) => listReceived(tx)))[0]!.state).toBe("REFUSEE");
    expect(await asAdmin(o, (tx) => getConnection(tx))).toMatchObject({ eventCursor: 6 });
  });
  it("[Actualiser] : une demande par minute au plus ; dernière synchro notée", async () => {
    const o = await seedOrg(owner, "EinvSync");
    expect(await asAdmin(o, (tx) => requestSync(tx, NOW))).toBe("AUCUNE");
    await connect(o, newSiren());
    expect(await asAdmin(o, (tx) => requestSync(tx, NOW))).toBe("OK");
    expect(await asAdmin(o, (tx) => requestSync(tx, new Date(NOW.getTime() + 30_000)))).toBe("TROP_TOT");
    expect(await asAdmin(o, (tx) => requestSync(tx, new Date(NOW.getTime() + 61_000)))).toBe("OK");
    await markSynced(app.db, o.orgId, NOW);
    expect((await asAdmin(o, (tx) => getConnection(tx)))!.lastSyncAt?.toISOString()).toBe(NOW.toISOString());
  });
});

describe("demandes d'envoi de statut", () => {
  async function setup(label: string) {
    const o = await seedOrg(owner, label);
    await connect(o, newSiren());
    await ingestReceived(app.db, o.orgId, [item(1)], 1);
    const id = (await asAdmin(o, (tx) => listReceived(tx)))[0]!.id;
    return { o, id };
  }
  it("demande → en attente à 5 s ; une seule à la fois ; annulée à temps ; l'état ne bouge qu'à l'envoi", async () => {
    const { o, id } = await setup("EinvReq");
    const r = await asAdmin(o, (tx) => requestStatus(tx, id, { kind: "VALIDEE" }, NOW));
    expect(r).toMatchObject({ ok: true, executeAt: new Date(NOW.getTime() + 5000) });
    expect(await asAdmin(o, (tx) => requestStatus(tx, id, { kind: "VALIDEE" }, NOW))).toEqual({ ok: false, reason: "EN_COURS" });
    if (!r.ok) throw new Error();
    expect(await asAdmin(o, (tx) => cancelStatusRequest(tx, r.requestId, new Date(NOW.getTime() + 2000)))).toBe("OK");
    expect((await asAdmin(o, (tx) => getReceived(tx, id)))).toMatchObject({ state: "A_REGARDER", request: { kind: "VALIDEE", state: "ANNULEE" } });
    const r2 = await asAdmin(o, (tx) => requestStatus(tx, id, { kind: "VALIDEE" }, NOW));
    if (!r2.ok) throw new Error();
    expect(await asAdmin(o, (tx) => cancelStatusRequest(tx, r2.requestId, new Date(NOW.getTime() + 6000)))).toBe("TROP_TARD");
  });
  it("envoyée → état de la facture + audit ; pas envoyée → facture inchangée", async () => {
    const { o, id } = await setup("EinvSent");
    const r = await asAdmin(o, (tx) => requestStatus(tx, id, { kind: "REFUSEE", reasonCode: "TX_TVA_ERR", note: "Taux faux" }, NOW));
    if (!r.ok) throw new Error();
    const sys = { orgId: o.orgId, role: "SYSTEM" as const };
    expect(await withOrgContext(app.db, sys, (tx) => loadStatusRequest(tx, r.requestId))).toMatchObject({ state: "EN_ATTENTE", platformInvoiceId: 1, kind: "REFUSEE", reasonCode: "TX_TVA_ERR", note: "Taux faux" });
    await withOrgContext(app.db, sys, (tx) => settleStatusRequest(tx, r.requestId, { state: "REFUSEE_PAR_PLATEFORME" }, NOW));
    expect(await asAdmin(o, (tx) => getReceived(tx, id))).toMatchObject({ state: "A_REGARDER", request: { state: "REFUSEE_PAR_PLATEFORME" } });
    const r2 = await asAdmin(o, (tx) => requestStatus(tx, id, { kind: "VALIDEE" }, NOW));
    if (!r2.ok) throw new Error();
    await withOrgContext(app.db, sys, (tx) => settleStatusRequest(tx, r2.requestId, { state: "ENVOYEE", eventId: 77 }, NOW));
    expect(await asAdmin(o, (tx) => getReceived(tx, id))).toMatchObject({ state: "VALIDEE" });
    expect(await countAs(owner, "audit_logs", `organization_id = '${o.orgId}' and action = 'RECEIVED_INVOICE_APPROVED' and user_id = '${o.adminId}'`)).toBe(1);
    // L'événement relu ensuite ne fait pas reculer l'état ; refuser après « C'est bon » n'est pas permis.
    await ingestEvents(app.db, o.orgId, [{ platformEventId: 77, platformInvoiceId: 1, code: "fr:205", at: NOW.toISOString() }], 77);
    expect(await asAdmin(o, (tx) => getReceived(tx, id))).toMatchObject({ state: "VALIDEE" });
    expect(await asAdmin(o, (tx) => requestStatus(tx, id, { kind: "REFUSEE", reasonCode: "DOUBLE_FACT" }, NOW))).toEqual({ ok: false, reason: "NON_PERMIS" });
  });
  it("facture payée ou refusée → plus aucune demande", async () => {
    const { o, id } = await setup("EinvPaid");
    await ingestEvents(app.db, o.orgId, [{ platformEventId: 1, platformInvoiceId: 1, code: "fr:212", at: NOW.toISOString() }], 1);
    expect(await asAdmin(o, (tx) => requestStatus(tx, id, { kind: "PAYEE", paidOn: "2026-12-14" }, NOW))).toEqual({ ok: false, reason: "NON_PERMIS" });
    expect(await asAdmin(o, (tx) => requestStatus(tx, crypto.randomUUID(), { kind: "VALIDEE" }, NOW))).toEqual({ ok: false, reason: "INTROUVABLE" });
  });
  it("incertaine : tranchée par le statut lu ; déblocage seulement après une actualisation qui ne le montre pas", async () => {
    const { o, id } = await setup("EinvUnsure");
    const sys = { orgId: o.orgId, role: "SYSTEM" as const };
    const r = await asAdmin(o, (tx) => requestStatus(tx, id, { kind: "VALIDEE" }, NOW));
    if (!r.ok) throw new Error();
    const t1 = new Date(NOW.getTime() + 6000);
    await withOrgContext(app.db, sys, (tx) => settleStatusRequest(tx, r.requestId, { state: "INCERTAINE" }, t1));
    expect(await asAdmin(o, (tx) => requestStatus(tx, id, { kind: "VALIDEE" }, t1))).toEqual({ ok: false, reason: "EN_COURS" });
    expect(await asAdmin(o, (tx) => unblockStatusRequest(tx, id, t1))).toBe("TROP_TOT");
    await markSynced(app.db, o.orgId, new Date(t1.getTime() + 1000));
    expect(await asAdmin(o, (tx) => getReceived(tx, id))).toMatchObject({ canUnblock: true });
    expect(await asAdmin(o, (tx) => unblockStatusRequest(tx, id, t1))).toBe("OK");
    expect(await asAdmin(o, (tx) => getReceived(tx, id))).toMatchObject({ state: "A_REGARDER", request: { state: "REFUSEE_PAR_PLATEFORME" }, canUnblock: false });
    expect(await countAs(owner, "audit_logs", `organization_id = '${o.orgId}' and action = 'EINVOICE_STATUS_UNBLOCKED'`)).toBe(1);
    // Une autre demande incertaine, puis notre statut apparaît : envoyée.
    const r2 = await asAdmin(o, (tx) => requestStatus(tx, id, { kind: "VALIDEE" }, t1));
    if (!r2.ok) throw new Error();
    await withOrgContext(app.db, sys, (tx) => settleStatusRequest(tx, r2.requestId, { state: "INCERTAINE" }, t1));
    await ingestEvents(app.db, o.orgId, [{ platformEventId: 9, platformInvoiceId: 1, code: "fr:205", at: t1.toISOString() }], 9);
    expect(await asAdmin(o, (tx) => getReceived(tx, id))).toMatchObject({ state: "VALIDEE", request: { state: "ENVOYEE" } });
  });
});
