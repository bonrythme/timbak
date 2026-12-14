import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withOrgContext, type OrgContext } from "./org-context.js";
import { appDb, ownerDb, seedOrg, type SeededOrg } from "./test-helpers.js";

/*
 * T2.4 étape 3a (ADR-032) — verrous de la migration 0016 : branchement, liens d'activation, factures reçues, fichiers,
 * TVA, statuts lus et demandes d'envoi isolés par entreprise, dirigeant ou tâche de fond seulement, colonnes figées,
 * et fonctions `einvoice_private` qui ne rendent rien d'une autre entreprise.
 */
const owner = ownerDb();
const app = appDb();
let A: SeededOrg;
let B: SeededOrg;

type Role = "ADMIN" | "FIELD" | "SYSTEM";
const ctx = (o: SeededOrg, role: Role = "ADMIN"): OrgContext => ({ orgId: o.orgId, userId: role === "FIELD" ? o.fieldId : o.adminId, role });
const as = <T>(o: SeededOrg, fn: Parameters<typeof withOrgContext<T>>[2], role: Role = "ADMIN") => withOrgContext<T>(app.db, ctx(o, role), fn);
const one = async (o: SeededOrg, q: ReturnType<typeof sql>, role: Role = "ADMIN") => as(o, async (tx) => (await tx.execute<{ id: string }>(q))[0]!.id, role);
const failMsg = (re: RegExp) => ({ cause: { message: expect.stringMatching(re) } });
const TOKEN = sql`decode(repeat('ab', 40), 'hex')`;
let sirenSeq = 100_000_000 + Math.floor(Math.random() * 190_000) * 1000;
const newSiren = () => String(++sirenSeq);
const hash = () => crypto.randomUUID().replaceAll("-", "").padEnd(64, "0");

const connection = (o: SeededOrg, siren: string, state = "ACTIF") =>
  one(
    o,
    state === "DEBRANCHE"
      ? sql`insert into einvoice_connections (organization_id, siren, env, state, activated_at, connected_by, connected_at, disconnected_at)
          values (${o.orgId}, ${siren}, 'SANDBOX', 'DEBRANCHE', now(), ${o.adminId}, now(), now()) returning id`
      : sql`insert into einvoice_connections (organization_id, siren, env, token_ciphertext, state, activated_at, connected_by, connected_at)
          values (${o.orgId}, ${siren}, 'SANDBOX', ${TOKEN}, ${state}::einvoice_connection_state, now(), ${o.adminId}, now()) returning id`,
  );
const session = async (o: SeededOrg, revoked = false) =>
  (
    await owner.db.execute<{ id: string }>(sql`insert into sessions (organization_id, user_id, token_hash, expires_at, revoked_at)
      values (${o.orgId}, ${o.adminId}, decode(${hash()}, 'hex'), now() + interval '1 day', ${revoked ? sql`now()` : null}) returning id`)
  )[0]!.id;
const link = async (o: SeededOrg, siren: string, opts: { sessionId?: string; stateHash?: string; expired?: boolean } = {}) => {
  const sessionId = opts.sessionId ?? (await session(o));
  return one(
    o,
    sql`insert into einvoice_activation_links (organization_id, siren, state_hash, verifier_ciphertext, user_id, session_id, created_at, expires_at)
      values (${o.orgId}, ${siren}, ${opts.stateHash ?? hash()}, ${TOKEN}, ${o.adminId}, ${sessionId},
              ${opts.expired ? sql`now() - interval '20 minutes'` : sql`now()`}, ${opts.expired ? sql`now() - interval '11 minutes'` : sql`now() + interval '10 minutes'`}) returning id`,
  );
};
let platformSeq = 1;
const invoice = (o: SeededOrg, role: Role = "ADMIN") =>
  one(
    o,
    sql`insert into received_invoices (organization_id, platform_invoice_id, received_at, is_credit_note, seller_name, number, total_ttc_cents, amounts_to_check, state, state_changed_at)
      values (${o.orgId}, ${platformSeq++}, now(), false, 'Leroy Pro', 'F2026-1182', 125400, false, 'A_REGARDER', now()) returning id`,
    role,
  );

beforeAll(async () => {
  A = await seedOrg(owner, "FactElecA");
  B = await seedOrg(owner, "FactElecB");
});
afterAll(async () => {
  await owner.close();
  await app.close();
});

describe("factures électroniques (migration 0016)", () => {
  it("une entreprise ne lit ni n'écrit les données de l'autre", async () => {
    await connection(A, newSiren());
    const inv = await invoice(A);
    await link(A, newSiren());
    await as(A, (tx) => tx.execute(sql`insert into received_invoice_files (organization_id, invoice_id, kind, content, media_type, sha256) values (${A.orgId}, ${inv}, 'ORIGINAL', '\x25504446', 'application/pdf', ${hash()})`));
    await as(A, (tx) => tx.execute(sql`insert into received_invoice_vat (organization_id, invoice_id, rate_bp, base_cents, vat_cents) values (${A.orgId}, ${inv}, 2000, 104500, 20900)`));
    await as(A, (tx) => tx.execute(sql`insert into einvoice_events (organization_id, invoice_id, platform_event_id, status_code, occurred_at) values (${A.orgId}, ${inv}, ${platformSeq++}, 'fr:202', now())`));
    await as(A, (tx) => tx.execute(sql`insert into einvoice_status_requests (organization_id, invoice_id, kind, state, requested_by, requested_at, execute_at) values (${A.orgId}, ${inv}, 'VALIDEE', 'EN_ATTENTE', ${A.adminId}, now(), now())`));
    for (const t of ["einvoice_connections", "einvoice_activation_links", "received_invoices", "received_invoice_files", "received_invoice_vat", "einvoice_events", "einvoice_status_requests"]) {
      expect(await as(B, async (tx) => (await tx.execute(sql`select 1 from ${sql.identifier(t)}`)).length)).toBe(0);
    }
    await expect(as(B, (tx) => tx.execute(sql`insert into received_invoice_vat (organization_id, invoice_id, rate_bp, base_cents, vat_cents) values (${B.orgId}, ${inv}, 2000, 1, 1)`))).rejects.toThrow();
  });

  it("le salarié ne lit ni n'écrit rien ; la tâche de fond lit et écrit", async () => {
    await invoice(A);
    expect(await as(A, async (tx) => (await tx.execute(sql`select 1 from received_invoices`)).length, "FIELD")).toBe(0);
    await expect(invoice(A, "FIELD")).rejects.toThrow();
    expect(await invoice(A, "SYSTEM")).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("facture reçue : seul l'état bouge ; fichiers, TVA et statuts lus ne changent jamais", async () => {
    const inv = await invoice(A);
    await as(A, (tx) => tx.execute(sql`update received_invoices set state = 'VALIDEE', state_changed_at = now() where id = ${inv}`));
    await expect(owner.db.execute(sql`update received_invoices set total_ttc_cents = 1 where id = ${inv}`)).rejects.toMatchObject(failMsg(/figée/));
    await expect(owner.db.execute(sql`delete from received_invoices where id = ${inv}`)).rejects.toMatchObject(failMsg(/ajout seulement/));
    await as(A, (tx) => tx.execute(sql`insert into einvoice_events (organization_id, invoice_id, platform_event_id, status_code, occurred_at) values (${A.orgId}, ${inv}, ${platformSeq++}, 'fr:205', now())`));
    await expect(owner.db.execute(sql`update einvoice_events set status_code = 'fr:210' where invoice_id = ${inv}`)).rejects.toThrow();
    await expect(owner.db.execute(sql`truncate received_invoice_files`)).rejects.toThrow();
  });

  it("fichiers : l'original porte toujours son contenu, le lisible identique peut être vide", async () => {
    const inv = await invoice(A);
    const h = hash();
    await as(A, (tx) => tx.execute(sql`insert into received_invoice_files (organization_id, invoice_id, kind, content, media_type, sha256) values (${A.orgId}, ${inv}, 'ORIGINAL', '\x25504446', 'application/pdf', ${h})`));
    await as(A, (tx) => tx.execute(sql`insert into received_invoice_files (organization_id, invoice_id, kind, content, media_type, sha256) values (${A.orgId}, ${inv}, 'LISIBLE', null, 'application/pdf', ${h})`));
    const inv2 = await invoice(A);
    await expect(as(A, (tx) => tx.execute(sql`insert into received_invoice_files (organization_id, invoice_id, kind, content, media_type, sha256) values (${A.orgId}, ${inv2}, 'ORIGINAL', null, 'application/xml', ${h})`))).rejects.toThrow();
  });

  it("un SIREN n'a qu'une ligne dans tout Timbak, débranchée comprise ; une entreprise n'a qu'un branchement", async () => {
    const s = newSiren();
    const C = await seedOrg(owner, "FactElecC");
    await connection(C, s, "DEBRANCHE");
    const D = await seedOrg(owner, "FactElecD");
    await expect(connection(D, s)).rejects.toThrow();
    await expect(connection(C, newSiren())).rejects.toThrow();
    // Débranché : sans jeton ; branché : avec.
    await expect(
      as(D, (tx) => tx.execute(sql`insert into einvoice_connections (organization_id, siren, env, state, activated_at, connected_by, connected_at) values (${D.orgId}, ${newSiren()}, 'SANDBOX', 'ACTIF', now(), ${D.adminId}, now())`)),
    ).rejects.toThrow();
  });

  it("branchement : SIREN et entreprise figés", async () => {
    const C = await seedOrg(owner, "FactElecE");
    const id = await connection(C, newSiren());
    await as(C, (tx) => tx.execute(sql`update einvoice_connections set invoice_cursor = 42, updated_at = now() where id = ${id}`));
    await expect(owner.db.execute(sql`update einvoice_connections set siren = '999999999' where id = ${id}`)).rejects.toMatchObject(failMsg(/figée/));
  });

  it("lien d'activation : utilisé une seule fois ; 10 minutes au plus", async () => {
    const id = await link(A, newSiren());
    await as(A, (tx) => tx.execute(sql`update einvoice_activation_links set used_at = now() where id = ${id}`));
    await expect(as(A, (tx) => tx.execute(sql`update einvoice_activation_links set used_at = now() where id = ${id}`))).rejects.toThrow();
    await expect(
      as(A, (tx) => tx.execute(sql`insert into einvoice_activation_links (organization_id, siren, state_hash, verifier_ciphertext, user_id, session_id, expires_at)
        values (${A.orgId}, ${newSiren()}, ${hash()}, ${TOKEN}, ${A.adminId}, ${crypto.randomUUID()}, now() + interval '1 hour')`)),
    ).rejects.toThrow();
  });

  it("demande de statut : une seule ouverte par facture, passages permis seulement", async () => {
    const inv = await invoice(A);
    const req = await one(A, sql`insert into einvoice_status_requests (organization_id, invoice_id, kind, reason_code, state, requested_by, requested_at, execute_at)
      values (${A.orgId}, ${inv}, 'REFUSEE', 'MONTANTTOTAL_ERR', 'EN_ATTENTE', ${A.adminId}, now(), now()) returning id`);
    await expect(
      as(A, (tx) => tx.execute(sql`insert into einvoice_status_requests (organization_id, invoice_id, kind, state, requested_by, requested_at, execute_at) values (${A.orgId}, ${inv}, 'VALIDEE', 'EN_ATTENTE', ${A.adminId}, now(), now())`)),
    ).rejects.toThrow();
    await as(A, (tx) => tx.execute(sql`update einvoice_status_requests set state = 'INCERTAINE', settled_at = now() where id = ${req}`));
    await expect(as(A, (tx) => tx.execute(sql`update einvoice_status_requests set state = 'ANNULEE' where id = ${req}`))).rejects.toMatchObject(failMsg(/interdit/));
    await as(A, (tx) => tx.execute(sql`update einvoice_status_requests set state = 'ENVOYEE', platform_event_id = 7 where id = ${req}`));
    // Refus sans motif, paiement sans date : refusés.
    await expect(
      as(A, (tx) => tx.execute(sql`insert into einvoice_status_requests (organization_id, invoice_id, kind, state, requested_by, requested_at, execute_at) values (${A.orgId}, ${inv}, 'REFUSEE', 'EN_ATTENTE', ${A.adminId}, now(), now())`)),
    ).rejects.toThrow();
    await expect(
      as(A, (tx) => tx.execute(sql`insert into einvoice_status_requests (organization_id, invoice_id, kind, state, requested_by, requested_at, execute_at) values (${A.orgId}, ${inv}, 'PAYEE', 'EN_ATTENTE', ${A.adminId}, now(), now())`)),
    ).rejects.toThrow();
  });
});

describe("einvoice_private : réponses sans donnée d'une autre entreprise", () => {
  it("siren_taken : vrai pour une autre entreprise (branchée, débranchée ou lien vivant), faux pour la sienne", async () => {
    const taken = async (siren: string, org: string) =>
      (await app.db.execute<{ t: boolean }>(sql`select einvoice_private.siren_taken(${siren}, ${org}, now()) as t`))[0]!.t;
    const s1 = newSiren();
    const C = await seedOrg(owner, "FactElecF");
    await connection(C, s1, "DEBRANCHE");
    expect(await taken(s1, A.orgId)).toBe(true);
    expect(await taken(s1, C.orgId)).toBe(false);
    const s2 = newSiren();
    await link(B, s2);
    expect(await taken(s2, A.orgId)).toBe(true);
    expect(await taken(s2, B.orgId)).toBe(false);
    const s3 = newSiren();
    await link(B, s3, { expired: true });
    expect(await taken(s3, A.orgId)).toBe(false);
  });

  it("resolve_activation : vide si lien expiré, utilisé, ou session révoquée", async () => {
    const resolve = async (h: string) => app.db.execute<{ organization_id: string; siren: string }>(sql`select * from einvoice_private.resolve_activation(${h}, now())`);
    const s = newSiren();
    const h1 = hash();
    await link(A, s, { stateHash: h1 });
    expect((await resolve(h1)).map((r) => [r.organization_id, r.siren])).toEqual([[A.orgId, s]]);
    const h2 = hash();
    await link(A, newSiren(), { stateHash: h2, sessionId: await session(A, true) });
    expect(await resolve(h2)).toHaveLength(0);
    const h3 = hash();
    await link(A, newSiren(), { stateHash: h3, expired: true });
    expect(await resolve(h3)).toHaveLength(0);
    const h4 = hash();
    const id = await link(A, newSiren(), { stateHash: h4 });
    await as(A, (tx) => tx.execute(sql`update einvoice_activation_links set used_at = now() where id = ${id}`));
    expect(await resolve(h4)).toHaveLength(0);
    expect(await resolve(hash())).toHaveLength(0);
  });

  it("activations_since et orgs_to_sync comptent juste", async () => {
    const before = (await app.db.execute<{ n: number }>(sql`select einvoice_private.activations_since(now() - interval '1 minute') as n`))[0]!.n;
    await link(B, newSiren());
    const after = (await app.db.execute<{ n: number }>(sql`select einvoice_private.activations_since(now() - interval '1 minute') as n`))[0]!.n;
    expect(after).toBe(before + 1);
    const C = await seedOrg(owner, "FactElecG");
    await connection(C, newSiren(), "A_RECONNECTER");
    const E = await seedOrg(owner, "FactElecH");
    await connection(E, newSiren(), "EN_VERIFICATION");
    const ids = (await app.db.execute<{ id: string }>(sql`select einvoice_private.orgs_to_sync() as id`)).map((r) => r.id);
    expect(ids).toContain(E.orgId);
    expect(ids).not.toContain(C.orgId);
  });

  it("l'API ne lit pas directement les tables d'une autre entreprise par ces fonctions", async () => {
    await expect(app.db.execute(sql`select * from einvoice_private.missing()`)).rejects.toThrow();
    // Aucun accès direct hors fonction pour le rôle propriétaire des fonctions.
    const rows = await owner.db.execute<{ login: boolean; bypass: boolean }>(sql`select rolcanlogin as login, rolbypassrls as bypass from pg_roles where rolname = 'timbak_einvoice'`);
    expect(rows[0]).toEqual({ login: false, bypass: false });
  });
});
