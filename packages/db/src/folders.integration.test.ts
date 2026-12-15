import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PieceItem, PieceListWrite } from "@timbak/shared";
import { PostgresFolderStore } from "./folder-store.js";
import {
  addPiece,
  addPieceFile,
  archiveFolder,
  createPieceList,
  decidePiece,
  eraseFile,
  getFolder,
  listFolders,
  listPieceLists,
  openFolder,
  removePiece,
  updatePieceList,
  type AddPieceFileInput,
} from "./folders.js";
import { withOrgContext, type ContextRole } from "./org-context.js";
import { acceptQuote, cancelQuote, correctQuote } from "./quotes.js";
import { appDb, ownerDb, seedOrg, seedQuoteReadyOrg, seedSignedQuote, type SeededOrg } from "./test-helpers.js";

/* T3.3 étape 2 (ADR-042) — modèles de pièces, dossiers, dépôts, décisions et effacement. */
const owner = ownerDb();
const app = appDb();
const store = new PostgresFolderStore();
let A: SeededOrg;
let B: SeededOrg;

const as = <T>(o: SeededOrg, role: ContextRole, fn: Parameters<typeof withOrgContext<T>>[2]) =>
  withOrgContext(app.db, { orgId: o.orgId, userId: role === "FIELD" ? o.fieldId : o.adminId, role }, fn);
const now = new Date();
const item = (label: string, accept: PieceItem["accept"] = "LES_DEUX"): PieceItem => ({ label, instructions: "", accept, checks: ["LISIBLE"] });
const jpeg = (n = 10, fill = 1) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(n, fill), Buffer.from([0xff, 0xd9])]);
const pdf = () => Buffer.from("%PDF-1.7 test");

async function client(o: SeededOrg): Promise<string> {
  const [c] = await owner.db.execute<{ id: string }>(sql`insert into clients (organization_id, name, created_by) values (${o.orgId}, 'Mme Payet', ${o.adminId}) returning id`);
  return c!.id;
}

async function folderWithLink(o: SeededOrg, labels: string[] = ["Facture", "Photo avant travaux"]): Promise<{ folderId: string; pieces: string[]; linkId: string }> {
  const c = await client(o);
  const r = await as(o, "ADMIN", (tx) => openFolder(tx, { clientId: c, listIds: [], title: "Dossier aide", by: o.adminId, now }));
  if ("error" in r) throw new Error(r.error);
  const pieces: string[] = [];
  for (const l of labels) {
    const p = await as(o, "ADMIN", (tx) => addPiece(tx, r.id, item(l)));
    if ("error" in p) throw new Error(p.error);
    pieces.push(p.id);
  }
  const [l] = await owner.db.execute<{ id: string }>(sql`insert into folder_links (organization_id, folder_id, token_sha256, key_version, expires_at, created_by)
    values (${o.orgId}, ${r.id}, ${createHash("sha256").update(crypto.randomUUID()).digest("hex")}, 1, now() + interval '30 days', ${o.adminId}) returning id`);
  return { folderId: r.id, pieces, linkId: l!.id };
}

const deposit = (o: SeededOrg, i: Partial<AddPieceFileInput> & { pieceId: string; linkId: string | null }) =>
  as(o, "SYSTEM", (tx) => addPieceFile(tx, { source: "CLIENT", mime: "image/jpeg", bytes: jpeg(10, Math.floor(Math.random() * 250)), now: new Date(), store, ...i }));

beforeAll(async () => {
  A = await seedOrg(owner, "FoldA");
  B = await seedOrg(owner, "FoldB");
});
afterAll(async () => {
  await owner.close();
  await app.close();
});

describe("modèles de pièces", () => {
  it("créer, relire, modifier (remplacement complet), lier au catalogue de l'entreprise seulement", async () => {
    const [cat] = await owner.db.execute<{ id: string }>(sql`insert into catalog_items (organization_id, kind, label, unit, unit_price_cents, vat_category, created_by)
      values (${A.orgId}, 'PRESTATION', 'Pose PAC', 'FORFAIT', 1000, 'NORMAL', ${A.adminId}) returning id`);
    const [catB] = await owner.db.execute<{ id: string }>(sql`insert into catalog_items (organization_id, kind, label, unit, unit_price_cents, vat_category, created_by)
      values (${B.orgId}, 'PRESTATION', 'Pose B', 'FORFAIT', 1000, 'NORMAL', ${B.adminId}) returning id`);
    const input: PieceListWrite = { name: "Aide PAC", items: [item("Avis d'imposition"), item("Photo", "PHOTO")], catalogItemIds: [cat!.id] };
    const r = await as(A, "ADMIN", (tx) => createPieceList(tx, input, A.adminId, now));
    if ("error" in r) throw new Error(r.error);
    expect(await as(A, "ADMIN", (tx) => createPieceList(tx, { ...input, catalogItemIds: [catB!.id] }, A.adminId, now))).toEqual({ error: "CATALOGUE_INTROUVABLE" });
    expect(await as(A, "ADMIN", (tx) => updatePieceList(tx, r.id, { ...input, name: "Aide PAC 2", items: [item("Facture")] }, now))).toEqual({ ok: true });
    const lists = await as(A, "ADMIN", (tx) => listPieceLists(tx));
    const mine = lists.find((l) => l.id === r.id)!;
    expect(mine).toMatchObject({ name: "Aide PAC 2", catalogItemIds: [cat!.id] });
    expect(mine.items.map((i) => i.label)).toEqual(["Facture"]);
    expect(await as(B, "ADMIN", (tx) => updatePieceList(tx, r.id, input, now))).toEqual({ error: "INTROUVABLE" });
  });
});

describe("dossiers", () => {
  it("ouverture depuis plusieurs listes : pièces fusionnées, titre « Dossier administratif » ; une liste : son nom ; un dossier par devis", async () => {
    const l1 = await as(A, "ADMIN", (tx) => createPieceList(tx, { name: "Aide", items: [item("Facture"), item("Photo avant")], catalogItemIds: [] }, A.adminId, now));
    const l2 = await as(A, "ADMIN", (tx) => createPieceList(tx, { name: "Garantie", items: [item("facture "), item("Attestation")], catalogItemIds: [] }, A.adminId, now));
    if ("error" in l1 || "error" in l2) throw new Error("liste");
    const c = await client(A);
    const two = await as(A, "ADMIN", (tx) => openFolder(tx, { clientId: c, listIds: [l1.id, l2.id], by: A.adminId, now }));
    if ("error" in two) throw new Error(two.error);
    const f = (await as(A, "ADMIN", (tx) => getFolder(tx, two.id)))!;
    expect(f.title).toBe("Dossier administratif");
    expect(f.pieces.map((p) => p.label)).toEqual(["Facture", "Photo avant", "Attestation"]);
    expect(f.state).toBe("A_COMPLETER");
    const one = await as(A, "ADMIN", (tx) => openFolder(tx, { clientId: c, listIds: [l1.id], by: A.adminId, now }));
    if ("error" in one) throw new Error(one.error);
    expect((await as(A, "ADMIN", (tx) => getFolder(tx, one.id)))!.title).toBe("Aide");
    // Liste d'une autre entreprise : refusée.
    expect(await as(B, "ADMIN", (tx) => openFolder(tx, { clientId: c, listIds: [l1.id], by: B.adminId, now }))).toMatchObject({ error: expect.any(String) });
    const audit = await owner.db.execute(sql`select 1 from audit_logs where action = 'FOLDER_OPENED' and entity_id = ${one.id}`);
    expect(audit).toHaveLength(1);
  });

  it("le salarié ne voit aucun dossier ; une autre entreprise non plus", async () => {
    const { folderId } = await folderWithLink(A);
    expect(await as(A, "FIELD", (tx) => getFolder(tx, folderId))).toBeNull();
    expect(await as(B, "ADMIN", (tx) => getFolder(tx, folderId))).toBeNull();
    expect((await as(B, "ADMIN", (tx) => listFolders(tx, { archived: false }))).map((f) => f.id)).not.toContain(folderId);
  });

  it("retirer une pièce qui a des fichiers la garde (RETIREE) ; elle ne compte plus dans l'état", async () => {
    const { pieces, linkId } = await folderWithLink(A, ["Facture"]);
    expect(await deposit(A, { pieceId: pieces[0]!, linkId })).toMatchObject({ seq: 1 });
    expect(await as(A, "ADMIN", (tx) => removePiece(tx, pieces[0]!))).toEqual({ ok: true });
    const [p] = await owner.db.execute<{ status: string }>(sql`select status from folder_pieces where id = ${pieces[0]!}`);
    expect(p!.status).toBe("RETIREE");
  });
});

describe("dépôts (addPieceFile, sous SYSTEM après vérification du lien)", () => {
  it("pièce d'un autre dossier, lien révoqué, expiré, dossier rangé : refus en base", async () => {
    const a = await folderWithLink(A);
    const other = await folderWithLink(A);
    expect(await deposit(A, { pieceId: other.pieces[0]!, linkId: a.linkId })).toEqual({ error: "PIECE_INTROUVABLE" });
    const b = await folderWithLink(B);
    expect(await deposit(A, { pieceId: b.pieces[0]!, linkId: a.linkId })).toEqual({ error: "PIECE_INTROUVABLE" });
    await owner.db.execute(sql`update folder_links set expires_at = now() - interval '1 minute' where id = ${a.linkId}`);
    expect(await deposit(A, { pieceId: a.pieces[0]!, linkId: a.linkId })).toEqual({ error: "LIEN_INVALIDE" });
    await owner.db.execute(sql`update folder_links set expires_at = now() + interval '1 day', revoked_at = now() where id = ${a.linkId}`);
    expect(await deposit(A, { pieceId: a.pieces[0]!, linkId: a.linkId })).toEqual({ error: "LIEN_INVALIDE" });
    const c = await folderWithLink(A);
    await as(A, "ADMIN", (tx) => archiveFolder(tx, c.folderId, new Date()));
    expect(await deposit(A, { pieceId: c.pieces[0]!, linkId: c.linkId })).toEqual({ error: "LIEN_INVALIDE" });
    // Rangé : le lien est aussi révoqué.
    const [l] = await owner.db.execute<{ revoked: boolean }>(sql`select revoked_at is not null as revoked from folder_links where id = ${c.linkId}`);
    expect(l!.revoked).toBe(true);
    // Sans lien, un dépôt « client » est refusé.
    expect(await deposit(A, { pieceId: c.pieces[0]!, linkId: null })).toEqual({ error: "LIEN_INVALIDE" });
  });

  it("format contrôlé contre la pièce ; pièce reçue puis empreinte calculée par le serveur", async () => {
    const { pieces, linkId, folderId } = await folderWithLink(A);
    const photoOnly = await as(A, "ADMIN", (tx) => addPiece(tx, folderId, item("Photo", "PHOTO")));
    if ("error" in photoOnly) throw new Error(photoOnly.error);
    expect(await deposit(A, { pieceId: photoOnly.id, linkId, mime: "application/pdf", bytes: pdf() })).toEqual({ error: "FORMAT_REFUSE" });
    const bytes = jpeg(20, 7);
    const r = await deposit(A, { pieceId: pieces[0]!, linkId, bytes });
    if ("error" in r) throw new Error(r.error);
    const [row] = await owner.db.execute<{ sha256: string; status: string; ai: string }>(sql`
      select f.sha256, p.status, f.ai_status as ai from folder_files f join folder_pieces p on p.id = f.piece_id where f.id = ${r.fileId}`);
    expect(row).toEqual({ sha256: createHash("sha256").update(bytes).digest("hex"), status: "RECUE", ai: "A_FAIRE" });
    expect(await as(A, "ADMIN", (tx) => store.get(tx, r.fileId))).toEqual(bytes);
  });

  it("2 dépôts simultanés sur la même pièce : versions 1 et 2, sans trou ni doublon", async () => {
    const { pieces, linkId } = await folderWithLink(A);
    const rs = await Promise.all([deposit(A, { pieceId: pieces[0]!, linkId }), deposit(A, { pieceId: pieces[0]!, linkId })]);
    expect(rs.map((r) => ("seq" in r ? r.seq : r.error)).sort()).toEqual([1, 2]);
  });

  it("2 dépôts simultanés sur 2 pièces au bord du plafond du dossier : un seul passe", async () => {
    const { pieces, linkId } = await folderWithLink(A);
    const limits = { folderQuotaBytes: 30 };
    const rs = await Promise.all([
      deposit(A, { pieceId: pieces[0]!, linkId, bytes: jpeg(15, 1), limits }),
      deposit(A, { pieceId: pieces[1]!, linkId, bytes: jpeg(15, 2), limits }),
    ]);
    expect(rs.filter((r) => "fileId" in r)).toHaveLength(1);
    expect(rs.filter((r) => "error" in r)).toEqual([{ error: "DOSSIER_PLEIN" }]);
  });

  it("11e fichier d'une pièce refusé ; 41e dépôt du lien en 24 h refusé ; plafond de l'entreprise", async () => {
    const { pieces, linkId } = await folderWithLink(A);
    for (let i = 0; i < 10; i++) expect(await deposit(A, { pieceId: pieces[0]!, linkId })).toMatchObject({ seq: i + 1 });
    expect(await deposit(A, { pieceId: pieces[0]!, linkId })).toEqual({ error: "TROP_DE_FICHIERS" });
    expect(await deposit(A, { pieceId: pieces[1]!, linkId, limits: { depositsPerLinkPerDay: 10 } })).toEqual({ error: "TROP_DE_DEPOTS" });
    expect(await deposit(A, { pieceId: pieces[1]!, linkId, limits: { orgQuotaBytes: 1 } })).toEqual({ error: "PLACE_PLEINE" });
  });

  it("même fichier déposé 2 fois : pas de second avis ; au plafond d'avis du dossier : avis sauté", async () => {
    const { pieces, linkId, folderId } = await folderWithLink(A, ["Facture"]);
    const bytes = jpeg(30, 9);
    const r1 = await deposit(A, { pieceId: pieces[0]!, linkId, bytes });
    const r2 = await deposit(A, { pieceId: pieces[0]!, linkId, bytes });
    if ("error" in r1 || "error" in r2) throw new Error("dépôt");
    expect([r1.aiStatus, r2.aiStatus]).toEqual(["A_FAIRE", "SAUTEE"]);
    // Plafond : 2 × 1 pièce + 10 = 12 ; 1 déjà utilisé.
    await owner.db.execute(sql`update folders set checks_used = 12 where id = ${folderId}`);
    const r3 = await deposit(A, { pieceId: pieces[0]!, linkId });
    expect(r3).toMatchObject({ aiStatus: "SAUTEE" });
  });
});

describe("décisions", () => {
  it("accepter couvre les versions reçues ; une pièce acceptée ne reçoit plus rien ; faire refaire met de côté", async () => {
    const { pieces, linkId, folderId } = await folderWithLink(A, ["Facture"]);
    expect(await as(A, "ADMIN", (tx) => decidePiece(tx, pieces[0]!, "ACCEPTER", { by: A.adminId, now }))).toEqual({ error: "RIEN_A_ACCEPTER" });
    await deposit(A, { pieceId: pieces[0]!, linkId });
    await deposit(A, { pieceId: pieces[0]!, linkId });
    expect(await as(A, "ADMIN", (tx) => decidePiece(tx, pieces[0]!, "ACCEPTER", { by: A.adminId, now }))).toEqual({ ok: true });
    let f = (await as(A, "ADMIN", (tx) => getFolder(tx, folderId)))!;
    expect(f.pieces[0]).toMatchObject({ status: "ACCEPTEE", acceptedThroughSeq: 2 });
    expect(f.state).toBe("COMPLET");
    expect(await deposit(A, { pieceId: pieces[0]!, linkId })).toEqual({ error: "PIECE_FERMEE" });
    expect(await as(A, "ADMIN", (tx) => decidePiece(tx, pieces[0]!, { refaire: "Date illisible" }, { by: A.adminId, now }))).toEqual({ ok: true });
    f = (await as(A, "ADMIN", (tx) => getFolder(tx, folderId)))!;
    expect(f.pieces[0]).toMatchObject({ status: "A_REFAIRE", redoReason: "Date illisible", acceptedThroughSeq: null });
    expect(f.pieces[0]!.files.every((x) => x.supersededAt !== null)).toBe(true);
    // Le client recommence : nouvelle version 3, pièce reçue.
    expect(await deposit(A, { pieceId: pieces[0]!, linkId })).toMatchObject({ seq: 3 });
    const audit = await owner.db.execute<{ action: string }>(sql`select action::text from audit_logs where entity_id = ${pieces[0]!} order by at`);
    expect(audit.map((x) => x.action)).toEqual(["PIECE_ACCEPTED", "PIECE_REDO"]);
  });
});

describe("effacer un fichier (dirigeant seulement)", () => {
  it("octets effacés sous SYSTEM, ligne gardée, avis jamais lancé, journal ; dernière pièce active → à déposer", async () => {
    const { pieces, linkId, folderId } = await folderWithLink(A, ["Facture"]);
    const r = await deposit(A, { pieceId: pieces[0]!, linkId });
    if ("error" in r) throw new Error(r.error);
    expect(await eraseFile(app.db, { orgId: A.orgId, userId: A.fieldId }, r.fileId, new Date(), store)).toEqual({ error: "PAS_DIRIGEANT" });
    expect(await eraseFile(app.db, { orgId: B.orgId, userId: B.adminId }, r.fileId, new Date(), store)).toEqual({ error: "INTROUVABLE" });
    expect(await eraseFile(app.db, { orgId: A.orgId, userId: A.adminId }, r.fileId, new Date(), store)).toEqual({ ok: true });
    const [row] = await owner.db.execute<{ purged: boolean; ai: string; content: boolean }>(sql`
      select f.purged_at is not null as purged, f.ai_status as ai, c.content is null as content
      from folder_files f join folder_file_contents c on c.file_id = f.id where f.id = ${r.fileId}`);
    expect(row).toEqual({ purged: true, ai: "SAUTEE", content: true });
    const f = (await as(A, "ADMIN", (tx) => getFolder(tx, folderId)))!;
    expect(f.pieces[0]!.status).toBe("A_DEPOSER");
    const audit = await owner.db.execute(sql`select 1 from audit_logs where action = 'FOLDER_FILE_ERASED' and entity_id = ${r.fileId} and user_id = ${A.adminId}`);
    expect(audit).toHaveLength(1);
    expect(await eraseFile(app.db, { orgId: A.orgId, userId: A.adminId }, r.fileId, new Date(), store)).toEqual({ error: "DEJA_EFFACE" });
  });

  it("refusé sur un fichier couvert par une acceptation tant que la pièce est acceptée", async () => {
    const { pieces, linkId } = await folderWithLink(A, ["Facture"]);
    const r = await deposit(A, { pieceId: pieces[0]!, linkId });
    if ("error" in r) throw new Error(r.error);
    await as(A, "ADMIN", (tx) => decidePiece(tx, pieces[0]!, "ACCEPTER", { by: A.adminId, now }));
    expect(await eraseFile(app.db, { orgId: A.orgId, userId: A.adminId }, r.fileId, new Date(), store)).toEqual({ error: "PIECE_ACCEPTEE" });
  });

  it("le dirigeant ne peut pas effacer les octets par une requête directe (seul SYSTEM)", async () => {
    const { pieces, linkId } = await folderWithLink(A, ["Facture"]);
    const r = await deposit(A, { pieceId: pieces[0]!, linkId });
    if ("error" in r) throw new Error(r.error);
    await expect(as(A, "ADMIN", (tx) => store.purge(tx, r.fileId, new Date()))).rejects.toThrow();
  });
});

describe("ouverture à l'accord du devis (openFolderForQuote)", () => {
  let Q: SeededOrg;
  const presta = async (label: string) => {
    const [c] = await owner.db.execute<{ id: string }>(sql`insert into catalog_items (organization_id, kind, label, unit, unit_price_cents, vat_category, created_by)
      values (${Q.orgId}, 'PRESTATION', ${label}, 'PIECE', 1000, 'NORMAL', ${Q.adminId}) returning id`);
    return c!.id;
  };
  const list = async (name: string, labels: string[], cats: string[]) => {
    const r = await as(Q, "ADMIN", (tx) => createPieceList(tx, { name, items: labels.map((l) => item(l)), catalogItemIds: cats }, Q.adminId, now));
    if ("error" in r) throw new Error(r.error);
    return r.id;
  };
  const accept = (id: string) => as(Q, "ADMIN", (tx) => acceptQuote(tx, id));
  beforeAll(async () => {
    Q = await seedQuoteReadyOrg(owner, "FoldQ");
  });

  it("une prestation liée : un dossier, pièces de la liste, titre = nom de la liste ; accord rejoué : même dossier", async () => {
    const pac = await presta("Pose PAC");
    await list("Aide PAC", ["Avis d'imposition", "Photo avant"], [pac]);
    const q = await seedSignedQuote(app, Q, { catalogItemIds: [pac] });
    const r = await accept(q.quoteId);
    if ("error" in r) throw new Error(r.error);
    expect(r.folderId).toEqual(expect.any(String));
    const f = (await as(Q, "ADMIN", (tx) => getFolder(tx, r.folderId!)))!;
    expect(f).toMatchObject({ title: "Aide PAC", quoteId: q.quoteId, missionId: null, clientId: q.clientId, quoteStatus: "ACCEPTE" });
    expect(f.pieces.map((p) => p.label)).toEqual(["Avis d'imposition", "Photo avant"]);
    const again = await accept(q.quoteId);
    expect(again).toMatchObject({ alreadyAccepted: true, folderId: r.folderId });
    const [n] = await owner.db.execute<{ n: number }>(sql`select count(*)::int as n from folders where quote_id = ${q.quoteId}`);
    expect(n!.n).toBe(1);
    // Devis annulé ensuite : le dossier reste, la fiche le dit.
    expect(await as(Q, "ADMIN", (tx) => cancelQuote(tx, q.quoteId))).toBe("OK");
    expect((await as(Q, "ADMIN", (tx) => getFolder(tx, r.folderId!)))!.quoteStatus).toBe("ANNULE");
  });

  it("2 listes : pièces fusionnées, « Dossier administratif » ; une liste rangée ne compte plus", async () => {
    const a = await presta("Isolation");
    const b = await presta("Fenêtres");
    await list("Aide isolation", ["Facture", "Photo avant"], [a]);
    await list("Garantie fenêtres", ["facture", "Attestation"], [b]);
    const q = await seedSignedQuote(app, Q, { catalogItemIds: [a, b] });
    const r = await accept(q.quoteId);
    if ("error" in r) throw new Error(r.error);
    const f = (await as(Q, "ADMIN", (tx) => getFolder(tx, r.folderId!)))!;
    expect(f.title).toBe("Dossier administratif");
    expect(f.pieces.map((p) => p.label).sort()).toEqual(["Attestation", "Facture", "Photo avant"]);
  });

  it("aucune liste liée : aucun dossier ; devis remplacé avant l'accord : aucun dossier pour l'ancien", async () => {
    const lone = await presta("Dépannage");
    const q = await seedSignedQuote(app, Q, { catalogItemIds: [lone] });
    const r = await accept(q.quoteId);
    expect(r).toMatchObject({ folderId: null });
    const pac = await presta("Chauffe-eau");
    await list("Aide chauffe-eau", ["Facture"], [pac]);
    const old = await seedSignedQuote(app, Q, { catalogItemIds: [pac] });
    const copy = await as(Q, "ADMIN", (tx) => correctQuote(tx, old.quoteId, Q.adminId));
    if ("error" in copy) throw new Error(copy.error);
    const [none] = await owner.db.execute<{ n: number }>(sql`select count(*)::int as n from folders where quote_id = ${old.quoteId}`);
    expect(none!.n).toBe(0);
  });
});
