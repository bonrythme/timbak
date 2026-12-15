import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withOrgContext, type OrgContext } from "./org-context.js";
import { appDb, ownerDb, seedOrg, type SeededOrg } from "./test-helpers.js";

/*
 * T3.3 étape 1 (ADR-041) — verrous de la migration 0027 : documents importés à signer, versions et octets,
 * dirigeant et tâches de fond seulement, isolés par entreprise ; versions en ajout seulement ; octets effaçables
 * seulement par la purge (SYSTEM).
 */
const owner = ownerDb();
const app = appDb();
let A: SeededOrg;
let B: SeededOrg;

type Role = "ADMIN" | "FIELD" | "SYSTEM";
const ctx = (o: SeededOrg, role: Role): OrgContext => ({ orgId: o.orgId, userId: role === "FIELD" ? o.fieldId : o.adminId, role });
const rows = (o: SeededOrg, role: Role, q: ReturnType<typeof sql>) => withOrgContext(app.db, ctx(o, role), async (tx) => [...(await tx.execute<Record<string, unknown>>(q))]);
const sha = (c: string) => c.repeat(64);

async function doc(o: SeededOrg): Promise<{ doc: string; v0: string }> {
  const [d] = await rows(o, "ADMIN", sql`insert into external_documents (organization_id, title, page_count, created_by) values (${o.orgId}, 'Contrat fournisseur', 2, ${o.adminId}) returning id`);
  const [v] = await rows(o, "ADMIN", sql`insert into external_document_versions (organization_id, document_id, seq, sha256, byte_size) values (${o.orgId}, ${d!["id"]}, 0, ${sha("a")}, 5) returning id`);
  await rows(o, "ADMIN", sql`insert into external_document_files (version_id, organization_id, content) values (${v!["id"]}, ${o.orgId}, ${Buffer.from("%PDF-")})`);
  return { doc: d!["id"] as string, v0: v!["id"] as string };
}

beforeAll(async () => {
  A = await seedOrg(owner, "DocsA");
  B = await seedOrg(owner, "DocsB");
});
afterAll(async () => {
  await owner.close();
  await app.close();
});

describe("documents importés (migration 0027)", () => {
  it("une entreprise ne lit ni n'écrit les documents de l'autre ; le salarié ne voit rien et n'écrit rien", async () => {
    const d = await doc(A);
    for (const t of ["external_documents", "external_document_versions", "external_document_files"]) {
      expect((await rows(A, "ADMIN", sql`select 1 from ${sql.identifier(t)}`)).length).toBeGreaterThan(0);
      expect(await rows(B, "ADMIN", sql`select 1 from ${sql.identifier(t)}`)).toHaveLength(0);
      expect(await rows(A, "FIELD", sql`select 1 from ${sql.identifier(t)}`)).toHaveLength(0);
    }
    await expect(rows(B, "ADMIN", sql`insert into external_document_versions (organization_id, document_id, seq, sha256, byte_size) values (${A.orgId}, ${d.doc}, 1, ${sha("b")}, 5)`)).rejects.toThrow();
    await expect(rows(A, "FIELD", sql`insert into external_documents (organization_id, title, page_count, created_by) values (${A.orgId}, 'x', 1, ${A.adminId})`)).rejects.toThrow();
    expect(await rows(B, "ADMIN", sql`update external_documents set title = 'piraté' where id = ${d.doc} returning id`)).toHaveLength(0);
  });

  it("versions en ajout seulement ; document jamais supprimé", async () => {
    const d = await doc(A);
    await expect(rows(A, "ADMIN", sql`update external_document_versions set sha256 = ${sha("c")} where id = ${d.v0}`)).rejects.toThrow();
    await expect(rows(A, "ADMIN", sql`delete from external_document_versions where id = ${d.v0}`)).rejects.toThrow();
    await expect(rows(A, "ADMIN", sql`delete from external_documents where id = ${d.doc}`)).rejects.toThrow();
    await expect(owner.db.execute(sql`update external_document_versions set sha256 = ${sha("c")} where id = ${d.v0}`)).rejects.toThrow();
  });

  it("octets : effacement refusé au dirigeant, permis à la purge (SYSTEM) en gardant la ligne ; jamais de suppression", async () => {
    const d = await doc(A);
    await expect(rows(A, "ADMIN", sql`update external_document_files set content = null, purged_at = now() where version_id = ${d.v0}`)).rejects.toThrow();
    await expect(rows(A, "ADMIN", sql`delete from external_document_files where version_id = ${d.v0}`)).rejects.toThrow();
    await expect(rows(A, "SYSTEM", sql`update external_document_files set content = ${Buffer.from("%PDF-autre")} where version_id = ${d.v0}`)).rejects.toThrow();
    expect(await rows(A, "SYSTEM", sql`update external_document_files set content = null, purged_at = now() where version_id = ${d.v0} returning version_id`)).toHaveLength(1);
    await expect(rows(A, "SYSTEM", sql`update external_document_files set purged_at = now() - interval '1 day' where version_id = ${d.v0}`)).rejects.toThrow();
  });

  it("fichier de plus de 20 Mo refusé par la base ; version signée sans signataire refusée", async () => {
    const d = await doc(A);
    const [v] = await rows(A, "ADMIN", sql`insert into external_document_versions (organization_id, document_id, seq, base_seq, sha256, byte_size, placements, signature_sha256, signed_by, signed_at)
      values (${A.orgId}, ${d.doc}, 1, 0, ${sha("b")}, 5, '[{"page":1,"x":0.5,"y":0.5,"size":"NORMAL","kind":"COMPLET"}]'::jsonb, ${sha("d")}, ${A.adminId}, now()) returning id`);
    await expect(rows(A, "ADMIN", sql`insert into external_document_files (version_id, organization_id, content) values (${v!["id"]}, ${A.orgId}, ${Buffer.alloc(20 * 1024 * 1024 + 1, 1)})`)).rejects.toThrow();
    await expect(rows(A, "ADMIN", sql`insert into external_document_versions (organization_id, document_id, seq, base_seq, sha256, byte_size, placements) values (${A.orgId}, ${d.doc}, 2, 1, ${sha("e")}, 5, '[{"page":1}]'::jsonb)`)).rejects.toThrow();
  });
});
