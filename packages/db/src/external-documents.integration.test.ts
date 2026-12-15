import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Placement } from "@timbak/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { appendSignedVersion, archiveExternalDocument, createExternalDocument, getExternalDocument, listExternalDocuments, readVersionFile } from "./external-documents.js";
import { withOrgContext, type OrgContext } from "./org-context.js";
import { appDb, ownerDb, seedOrg, type SeededOrg } from "./test-helpers.js";

/** Documents importés à signer (T3.3 étape 1, ADR-041) : magasin, garde de concurrence, plafonds, journal. */
const owner = ownerDb();
const app = appDb();
let A: SeededOrg;
let B: SeededOrg;

const ctx = (o: SeededOrg): OrgContext => ({ orgId: o.orgId, userId: o.adminId, role: "ADMIN" });
const as = <T>(o: SeededOrg, fn: Parameters<typeof withOrgContext<T>>[2]) => withOrgContext<T>(app.db, ctx(o), fn);
const hex = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const PDF = Buffer.from("%PDF-1.7 original");
const P: Placement[] = [{ page: 1, x: 0.5, y: 0.5, size: "NORMAL", kind: "COMPLET" }];
const NOW = new Date("2026-12-15T10:00:00Z");
const signer = (suffix: string) => async (base: Buffer) => ({ pdf: Buffer.concat([base, Buffer.from(` signé ${suffix}`)]), signatureSha256: "d".repeat(64) });

async function newDoc(o: SeededOrg, pdf = PDF) {
  const r = await as(o, (tx) => createExternalDocument(tx, { title: "Contrat fournisseur", clientId: null, pdf, pageCount: 1, hasPriorSignature: false, by: o.adminId, now: NOW }));
  if ("error" in r) throw new Error(r.error);
  return r.id;
}
const sign = (o: SeededOrg, id: string, baseSeq: number, expectedSha256: string, expectedLatestSeq: number, suffix = "1", extra: { maxVersions?: number; quotaBytes?: number } = {}) =>
  as(o, (tx) => appendSignedVersion(tx, { documentId: id, baseSeq, expectedSha256, expectedLatestSeq, placements: P, by: o.adminId, now: NOW, sign: signer(suffix), ...extra }));

beforeAll(async () => {
  A = await seedOrg(owner, "MagasinA");
  B = await seedOrg(owner, "MagasinB");
});
afterAll(async () => {
  await owner.close();
  await app.close();
});

describe("magasin des documents importés", () => {
  it("import puis signature : nouvelle version, original intact, état « Signé », journal avant/après", async () => {
    const id = await newDoc(A);
    const r = await sign(A, id, 0, hex(PDF), 0);
    expect(r).toMatchObject({ seq: 1, baseSha256: hex(PDF) });
    const d = await as(A, (tx) => getExternalDocument(tx, id));
    expect(d).toMatchObject({ state: "SIGNE", hasPriorSignature: false, pageCount: 1 });
    expect(d!.versions.map((v) => [v.seq, v.baseSeq, v.placementCount])).toEqual([[0, null, 0], [1, 0, 1]]);
    expect((await as(A, (tx) => readVersionFile(tx, id, 0)))!.content!.equals(PDF)).toBe(true);
    const signed = (await as(A, (tx) => readVersionFile(tx, id, 1)))!;
    expect(signed.sha256).toBe(hex(signed.content!));
    const [log] = await owner.db.execute<{ action: string; sha256: string; base_sha256: string; user_id: string }>(
      sql`select action, sha256, base_sha256, user_id from audit_logs where entity_id = ${id}`,
    );
    expect(log).toEqual({ action: "EXTERNAL_DOCUMENT_SIGNED", sha256: signed.sha256, base_sha256: hex(PDF), user_id: A.adminId });
  });

  it("empreinte périmée ou dernière version périmée → DOCUMENT_CHANGE, rien d'écrit", async () => {
    const id = await newDoc(A);
    expect(await sign(A, id, 0, "f".repeat(64), 0)).toEqual({ error: "DOCUMENT_CHANGE" });
    await sign(A, id, 0, hex(PDF), 0);
    // Second onglet resté sur l'original (dernière version connue = 0).
    expect(await sign(A, id, 0, hex(PDF), 0, "2")).toEqual({ error: "DOCUMENT_CHANGE" });
    // Base ni dernière ni original.
    const v1 = (await as(A, (tx) => readVersionFile(tx, id, 1)))!.sha256;
    await sign(A, id, 1, v1, 1, "3");
    expect(await sign(A, id, 1, v1, 2, "4")).toEqual({ error: "DOCUMENT_CHANGE" });
    expect((await as(A, (tx) => getExternalDocument(tx, id)))!.versions).toHaveLength(3);
  });

  it("recommencer depuis l'original deux fois en même temps (deux onglets) : une seule version", async () => {
    const id = await newDoc(A);
    const results = await Promise.all([sign(A, id, 0, hex(PDF), 0, "a"), sign(A, id, 0, hex(PDF), 0, "b")]);
    expect(results.filter((r) => "seq" in r)).toHaveLength(1);
    expect(results.filter((r) => "error" in r && r.error === "DOCUMENT_CHANGE")).toHaveLength(1);
  });

  it("plafonds : versions par document et place par entreprise", async () => {
    const id = await newDoc(A);
    const v0 = hex(PDF);
    await sign(A, id, 0, v0, 0, "x", { maxVersions: 2 });
    expect(await sign(A, id, 0, v0, 1, "y", { maxVersions: 2 })).toEqual({ error: "TROP_DE_VERSIONS" });
    expect(await sign(A, id, 0, v0, 1, "z", { quotaBytes: 10 })).toEqual({ error: "PLACE_PLEINE" });
    const r = await as(A, (tx) => createExternalDocument(tx, { title: "Autre", clientId: null, pdf: PDF, pageCount: 1, hasPriorSignature: false, by: A.adminId, now: NOW, quotaBytes: 10 }));
    expect(r).toEqual({ error: "PLACE_PLEINE" });
  });

  it("autre entreprise : introuvable ; liste, recherche et rangement", async () => {
    const id = await newDoc(A);
    expect(await sign(B, id, 0, hex(PDF), 0)).toEqual({ error: "INTROUVABLE" });
    expect(await as(B, (tx) => readVersionFile(tx, id, 0))).toBeNull();
    expect(await as(B, (tx) => getExternalDocument(tx, id))).toBeNull();
    const before = await as(A, (tx) => listExternalDocuments(tx, { archived: false, q: "fournisseur" }));
    expect(before.some((d) => d.id === id)).toBe(true);
    expect(await as(A, (tx) => archiveExternalDocument(tx, id, NOW))).toBe(true);
    expect((await as(A, (tx) => listExternalDocuments(tx, { archived: false, q: null }))).some((d) => d.id === id)).toBe(false);
    expect((await as(A, (tx) => listExternalDocuments(tx, { archived: true, q: null }))).some((d) => d.id === id)).toBe(true);
    expect(await as(B, (tx) => archiveExternalDocument(tx, id, NOW))).toBe(false);
  });

  it("fichier purgé : lecture sans octets", async () => {
    const id = await newDoc(A);
    await withOrgContext(app.db, { orgId: A.orgId, role: "SYSTEM" }, (tx) =>
      tx.execute(sql`update external_document_files f set content = null, purged_at = now() from external_document_versions v where v.id = f.version_id and v.document_id = ${id}`),
    );
    const f = await as(A, (tx) => readVersionFile(tx, id, 0));
    expect(f).toMatchObject({ content: null, sha256: hex(PDF) });
    expect((await as(A, (tx) => getExternalDocument(tx, id)))!.versions[0]!.purged).toBe(true);
  });
});
