import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withOrgContext, type OrgContext } from "./org-context.js";
import { appDb, ownerDb, seedOrg, type SeededOrg } from "./test-helpers.js";

/*
 * T3.3 étape 2 (ADR-042) — verrous de la migration 0028 : modèles de pièces, dossiers, pièces, fichiers et liens,
 * dirigeant et tâches de fond seulement, isolés par entreprise ; fichiers en ajout seulement ; octets effaçables
 * seulement sous SYSTEM ; un seul lien actif ; page publique lue par une seule fonction en lecture seule.
 */
const owner = ownerDb();
const app = appDb();
let A: SeededOrg;
let B: SeededOrg;

type Role = "ADMIN" | "FIELD" | "SYSTEM";
const ctx = (o: SeededOrg, role: Role): OrgContext => ({ orgId: o.orgId, userId: role === "FIELD" ? o.fieldId : o.adminId, role });
const rows = (o: SeededOrg, role: Role, q: ReturnType<typeof sql>) => withOrgContext(app.db, ctx(o, role), async (tx) => [...(await tx.execute<Record<string, unknown>>(q))]);
const sha = (c: string) => c.repeat(64);
const tokenHash = (t: string) => createHash("sha256").update(t).digest("hex");

interface Seed {
  client: string;
  folder: string;
  piece: string;
  file: string;
}

async function seedFolder(o: SeededOrg): Promise<Seed> {
  const [c] = await rows(o, "ADMIN", sql`insert into clients (organization_id, name, created_by) values (${o.orgId}, 'Mme Payet', ${o.adminId}) returning id`);
  const [f] = await rows(o, "ADMIN", sql`insert into folders (organization_id, client_id, title, opened_by) values (${o.orgId}, ${c!["id"]}, 'Dossier aide', ${o.adminId}) returning id`);
  const [p] = await rows(o, "ADMIN", sql`insert into folder_pieces (organization_id, folder_id, position, label, accept) values (${o.orgId}, ${f!["id"]}, 1, 'Facture', 'LES_DEUX') returning id`);
  const [fi] = await rows(o, "SYSTEM", sql`insert into folder_files (organization_id, piece_id, seq, source, mime, byte_size, sha256) values (${o.orgId}, ${p!["id"]}, 1, 'CLIENT', 'image/jpeg', 5, ${sha("a")}) returning id`);
  await rows(o, "SYSTEM", sql`insert into folder_file_contents (file_id, organization_id, content) values (${fi!["id"]}, ${o.orgId}, ${Buffer.from([0xff, 0xd8, 0xff, 0xd9, 0])})`);
  return { client: c!["id"] as string, folder: f!["id"] as string, piece: p!["id"] as string, file: fi!["id"] as string };
}

beforeAll(async () => {
  A = await seedOrg(owner, "DossA");
  B = await seedOrg(owner, "DossB");
});
afterAll(async () => {
  await owner.close();
  await app.close();
});

const TABLES = ["piece_lists", "piece_list_items", "piece_list_catalog", "folders", "folder_pieces", "folder_files", "folder_file_contents", "folder_links"];

describe("dossiers administratifs (migration 0028)", () => {
  it("une entreprise ne lit ni n'écrit les dossiers de l'autre ; le salarié ne voit rien et n'écrit rien", async () => {
    const s = await seedFolder(A);
    const [l] = await rows(A, "ADMIN", sql`insert into piece_lists (organization_id, name, created_by) values (${A.orgId}, 'Aide', ${A.adminId}) returning id`);
    await rows(A, "ADMIN", sql`insert into piece_list_items (organization_id, list_id, position, label, accept) values (${A.orgId}, ${l!["id"]}, 1, 'Photo', 'PHOTO')`);
    const [cat] = await owner.db.execute<{ id: string }>(sql`insert into catalog_items (organization_id, kind, label, unit, unit_price_cents, vat_category, created_by)
      values (${A.orgId}, 'PRESTATION', 'Pose', 'FORFAIT', 1000, 'NORMAL', ${A.adminId}) returning id`);
    await rows(A, "ADMIN", sql`insert into piece_list_catalog (organization_id, list_id, catalog_item_id) values (${A.orgId}, ${l!["id"]}, ${cat!.id})`);
    await rows(A, "ADMIN", sql`insert into folder_links (organization_id, folder_id, token_sha256, key_version, expires_at, created_by) values (${A.orgId}, ${s.folder}, ${tokenHash(crypto.randomUUID())}, 1, now() + interval '30 days', ${A.adminId})`);
    for (const t of TABLES) {
      expect({ t, n: (await rows(A, "ADMIN", sql`select 1 from ${sql.identifier(t)}`)).length > 0 }).toEqual({ t, n: true });
      expect({ t, n: (await rows(B, "ADMIN", sql`select 1 from ${sql.identifier(t)}`)).length }).toEqual({ t, n: 0 });
      expect({ t, n: (await rows(A, "FIELD", sql`select 1 from ${sql.identifier(t)}`)).length }).toEqual({ t, n: 0 });
    }
    await expect(rows(B, "ADMIN", sql`insert into folder_pieces (organization_id, folder_id, position, label, accept) values (${A.orgId}, ${s.folder}, 2, 'x', 'PHOTO')`)).rejects.toThrow();
    // Pièce de B rattachée au dossier de A : refusée (clé étrangère même entreprise).
    await expect(rows(B, "ADMIN", sql`insert into folder_pieces (organization_id, folder_id, position, label, accept) values (${B.orgId}, ${s.folder}, 2, 'x', 'PHOTO')`)).rejects.toThrow();
    await expect(rows(A, "FIELD", sql`insert into folders (organization_id, client_id, title, opened_by) values (${A.orgId}, ${s.client}, 'x', ${A.adminId})`)).rejects.toThrow();
    expect(await rows(B, "ADMIN", sql`update folders set title = 'piraté' where id = ${s.folder} returning id`)).toHaveLength(0);
    // Catalogue d'une autre entreprise : refusé.
    const [catB] = await owner.db.execute<{ id: string }>(sql`insert into catalog_items (organization_id, kind, label, unit, unit_price_cents, vat_category, created_by)
      values (${B.orgId}, 'PRESTATION', 'Pose B', 'FORFAIT', 1000, 'NORMAL', ${B.adminId}) returning id`);
    await expect(rows(A, "ADMIN", sql`insert into piece_list_catalog (organization_id, list_id, catalog_item_id) values (${A.orgId}, ${l!["id"]}, ${catB!.id})`)).rejects.toThrow();
  });

  it("fichiers : jamais supprimés ; seuls l'avis, la mise de côté (une fois) et l'effacement changent", async () => {
    const s = await seedFolder(A);
    await expect(rows(A, "ADMIN", sql`delete from folder_files where id = ${s.file}`)).rejects.toThrow();
    await expect(owner.db.execute(sql`delete from folder_files where id = ${s.file}`)).rejects.toThrow();
    await expect(rows(A, "ADMIN", sql`update folder_files set sha256 = ${sha("b")} where id = ${s.file}`)).rejects.toThrow();
    await expect(rows(A, "ADMIN", sql`update folder_files set seq = 2 where id = ${s.file}`)).rejects.toThrow();
    expect(await rows(A, "SYSTEM", sql`update folder_files set ai_status = 'EN_COURS', ai_attempts = 1 where id = ${s.file} returning id`)).toHaveLength(1);
    expect(await rows(A, "ADMIN", sql`update folder_files set superseded_at = now() where id = ${s.file} returning id`)).toHaveLength(1);
    await expect(rows(A, "ADMIN", sql`update folder_files set superseded_at = null where id = ${s.file}`)).rejects.toThrow();
    await expect(rows(A, "ADMIN", sql`update folder_files set superseded_at = now() + interval '1 day' where id = ${s.file}`)).rejects.toThrow();
    // L'effacement (purged_at) seulement sous SYSTEM.
    await expect(rows(A, "ADMIN", sql`update folder_files set purged_at = now() where id = ${s.file}`)).rejects.toThrow();
    expect(await rows(A, "SYSTEM", sql`update folder_files set purged_at = now() where id = ${s.file} returning id`)).toHaveLength(1);
    await expect(rows(A, "SYSTEM", sql`update folder_files set purged_at = null where id = ${s.file}`)).rejects.toThrow();
  });

  it("octets : effacement refusé au dirigeant, permis sous SYSTEM en gardant la ligne ; jamais de suppression ni de remplacement", async () => {
    const s = await seedFolder(A);
    await expect(rows(A, "ADMIN", sql`update folder_file_contents set content = null, purged_at = now() where file_id = ${s.file}`)).rejects.toThrow();
    await expect(rows(A, "ADMIN", sql`delete from folder_file_contents where file_id = ${s.file}`)).rejects.toThrow();
    await expect(rows(A, "SYSTEM", sql`update folder_file_contents set content = ${Buffer.from("autre")} where file_id = ${s.file}`)).rejects.toThrow();
    expect(await rows(A, "SYSTEM", sql`update folder_file_contents set content = null, purged_at = now() where file_id = ${s.file} returning file_id`)).toHaveLength(1);
  });

  it("formats, tailles et valeurs contrôlés par la base", async () => {
    const s = await seedFolder(A);
    const ins = (mime: string, size: number, source = "CLIENT", seq = 9) =>
      rows(A, "SYSTEM", sql`insert into folder_files (organization_id, piece_id, seq, source, mime, byte_size, sha256) values (${A.orgId}, ${s.piece}, ${seq}, ${source}, ${mime}, ${size}, ${sha("c")}) returning id`);
    await expect(ins("image/svg+xml", 10)).rejects.toThrow();
    await expect(ins("application/pdf", 10 * 1024 * 1024 + 1)).rejects.toThrow();
    expect(await ins("application/pdf", 10 * 1024 * 1024 + 1, "SIGNATURE", 10)).toHaveLength(1);
    await expect(ins("application/pdf", 20 * 1024 * 1024 + 1, "SIGNATURE", 11)).rejects.toThrow();
    // seq unique par pièce.
    await expect(ins("image/png", 10, "CLIENT", 1)).rejects.toThrow();
    await expect(rows(A, "ADMIN", sql`insert into folder_pieces (organization_id, folder_id, position, label, accept, checks) values (${A.orgId}, ${s.folder}, 3, 'x', 'PHOTO', array['LISIBLE','AUTRE'])`)).rejects.toThrow();
    await expect(rows(A, "ADMIN", sql`insert into folder_pieces (organization_id, folder_id, position, label, accept, status) values (${A.orgId}, ${s.folder}, 3, 'x', 'PHOTO', 'CONFORME')`)).rejects.toThrow();
    await expect(rows(A, "ADMIN", sql`update folders set title = ${"x".repeat(121)} where id = ${s.folder}`)).rejects.toThrow();
    await expect(rows(A, "SYSTEM", sql`update folder_files set ai_motif = ${"x".repeat(121)} where id = ${s.file}`)).rejects.toThrow();
    await expect(rows(A, "SYSTEM", sql`update folder_files set ai_attempts = 4 where id = ${s.file}`)).rejects.toThrow();
    await expect(rows(A, "SYSTEM", sql`insert into folder_file_contents (file_id, organization_id, content) values (${s.file}, ${A.orgId}, ${Buffer.alloc(20 * 1024 * 1024 + 1, 1)})`)).rejects.toThrow();
  });

  it("un seul lien actif par dossier ; un dossier par devis", async () => {
    const s = await seedFolder(A);
    const link = () =>
      rows(A, "ADMIN", sql`insert into folder_links (organization_id, folder_id, token_sha256, key_version, expires_at, created_by) values (${A.orgId}, ${s.folder}, ${tokenHash(crypto.randomUUID())}, 1, now() + interval '30 days', ${A.adminId}) returning id`);
    const [l1] = await link();
    await expect(link()).rejects.toThrow();
    await rows(A, "ADMIN", sql`update folder_links set revoked_at = now() where id = ${l1!["id"]}`);
    expect(await link()).toHaveLength(1);
    await expect(rows(A, "ADMIN", sql`insert into folder_links (organization_id, folder_id, token_sha256, key_version, expires_at, created_by) values (${A.orgId}, ${s.folder}, 'pas-hexa', 1, now(), ${A.adminId})`)).rejects.toThrow();
  });

  it("depot_resolve : seule porte de la page publique, lecture seule, rien d'une autre entreprise ni d'un lien mort", async () => {
    const s = await seedFolder(A);
    const tok = crypto.randomUUID();
    await rows(A, "ADMIN", sql`insert into folder_links (organization_id, folder_id, token_sha256, key_version, expires_at, created_by) values (${A.orgId}, ${s.folder}, ${tokenHash(tok)}, 1, now() + interval '30 days', ${A.adminId})`);
    // Sans contexte d'entreprise (la page ne connaît que le jeton).
    const r = await app.db.execute<{ organization_id: string; folder_id: string; company_name: string; folder_title: string; pieces: { label: string; state: string; files: number }[] }>(
      sql`select * from depot_private.depot_resolve(${tokenHash(tok)})`,
    );
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ organization_id: A.orgId, folder_id: s.folder, company_name: "Entreprise DossA", folder_title: "Dossier aide" });
    expect(r[0]!.pieces).toEqual([expect.objectContaining({ id: s.piece, label: "Facture", state: "A_DEPOSER", files: 1 })]);
    expect(await app.db.execute(sql`select * from depot_private.depot_resolve(${tokenHash("inconnu")})`)).toHaveLength(0);
    // Lien révoqué, expiré, dossier rangé : rien.
    await owner.db.execute(sql`update folder_links set expires_at = now() - interval '1 second' where token_sha256 = ${tokenHash(tok)}`);
    expect(await app.db.execute(sql`select * from depot_private.depot_resolve(${tokenHash(tok)})`)).toHaveLength(0);
    await owner.db.execute(sql`update folder_links set expires_at = now() + interval '1 day' where token_sha256 = ${tokenHash(tok)}`);
    await owner.db.execute(sql`update folders set archived_at = now() where id = ${s.folder}`);
    expect(await app.db.execute(sql`select * from depot_private.depot_resolve(${tokenHash(tok)})`)).toHaveLength(0);
  });

  it("orgs_with_folder_work : réservée à la tâche de fond", async () => {
    await expect(rows(A, "ADMIN", sql`select * from folderjobs_private.orgs_with_folder_work(now())`)).rejects.toThrow();
    const s = await seedFolder(A);
    void s;
    const got = await rows(A, "SYSTEM", sql`select * from folderjobs_private.orgs_with_folder_work(now()) as id`);
    expect(got.map((x) => x["id"])).toContain(A.orgId);
  });

  it("nouvelles valeurs : action DEPOT_EMAIL, journal des dossiers, document importé relié à une pièce", async () => {
    const kinds = await owner.db.execute<{ v: string }>(sql`select unnest(enum_range(null::pending_action_kind))::text as v`);
    expect(kinds.map((k) => k.v)).toContain("DEPOT_EMAIL");
    const acts = await owner.db.execute<{ v: string }>(sql`select unnest(enum_range(null::audit_action))::text as v`);
    expect(acts.map((k) => k.v)).toEqual(expect.arrayContaining(["FOLDER_OPENED", "DEPOT_LINK_EMAILED", "PIECE_ACCEPTED", "PIECE_REDO", "FOLDER_FILE_ERASED"]));
    const s = await seedFolder(A);
    expect(await rows(A, "ADMIN", sql`insert into audit_logs (organization_id, user_id, action, entity_type, entity_id) values (${A.orgId}, ${A.adminId}, 'FOLDER_OPENED', 'FOLDER', ${s.folder}) returning id`)).toHaveLength(1);
    const [d] = await rows(A, "ADMIN", sql`insert into external_documents (organization_id, title, page_count, created_by, folder_file_id) values (${A.orgId}, 'Pièce', 1, ${A.adminId}, ${s.file}) returning id`);
    expect(d).toBeDefined();
    const sB = await seedFolder(B);
    await expect(rows(A, "ADMIN", sql`insert into external_documents (organization_id, title, page_count, created_by, folder_file_id) values (${A.orgId}, 'Pièce', 1, ${A.adminId}, ${sB.file})`)).rejects.toThrow();
  });
});
