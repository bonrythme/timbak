import { createHash } from "node:crypto";
import { PDFDocument } from "@cantoo/pdf-lib";
import { leaderSignatures, organizations } from "@timbak/db";
import { appDb, ownerDb } from "@timbak/db/testing";
import { eq, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { makePng } from "../pdf/png-fixture.test-helper.js";
import { testServer } from "../test-support.js";

/* T3.3 PR 2b, tâche 12 (ADR-042) — signer une pièce PDF du dossier ; la version signée revient dans la pièce. */
const app = appDb();
const owner = ownerDb();
afterAll(async () => {
  await app.close();
  await owner.close();
});

type T = ReturnType<typeof testServer>;
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const req = (t: T, method: "GET" | "POST", url: string, token: string, payload?: object) =>
  t.server.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}) });
const PNG = makePng(40, 20);
const block = { page: 1, x: 0.7, y: 0.85, size: "NORMAL", kind: "COMPLET" } as const;

async function pdf(build?: (d: PDFDocument) => void | Promise<void>): Promise<Buffer> {
  const d = await PDFDocument.create();
  d.addPage([595, 842]).drawText("Contrat", { x: 50, y: 780, size: 14 });
  if (build) await build(d);
  return Buffer.from(await d.save({ useObjectStreams: false }));
}

async function setup(t: T) {
  const email = `signer-${crypto.randomUUID().slice(0, 8)}@exemple.fr`;
  const before = t.email.sent.length;
  await t.server.inject({ method: "POST", url: "/auth/signup", payload: { organizationName: "Nom provisoire", displayName: "Paul", email } });
  const code = (await t.waitForEmails(before + 1)).at(-1)!.code;
  const token = (await t.server.inject({ method: "POST", url: "/auth/login/verify", payload: { email, code } })).json().token as string;
  const me = (await req(t, "GET", "/me", token)).json();
  const orgId = me.organization.id as string;
  await owner.db.update(organizations).set({ legalName: "PLOMBERIE DU LAGON", addressLine1: "12 RUE DES LILAS", postalCode: "97400", city: "SAINT-DENIS", siret: "99900000100019" }).where(eq(organizations.id, orgId));
  await owner.db.insert(leaderSignatures).values({ organizationId: orgId, userId: me.user.id, imagePng: PNG, source: "DRAWN", sha256: sha(PNG) });
  const clientId = (await req(t, "POST", "/clients", token, { name: "Mme Payet", email: null, phone: null, addressLine1: null, addressLine2: null, postalCode: null, city: null })).json().id as string;
  const item = (label: string) => ({ label, instructions: "", accept: "LES_DEUX", checks: ["LISIBLE"] });
  const list = (await req(t, "POST", "/piece-lists", token, { name: "Contrat", items: [item("Contrat à signer")], catalogItemIds: [] })).json();
  const folder = (await req(t, "POST", "/folders", token, { clientId, listIds: [list.id] })).json();
  return { token, orgId, folder, pieceId: folder.pieces[0].id as string };
}

async function put(orgId: string, pieceId: string, bytes: Buffer, mime = "application/pdf") {
  const [f] = await owner.db.execute<{ id: string }>(sql`insert into folder_files (organization_id, piece_id, seq, source, mime, byte_size, sha256)
    values (${orgId}, ${pieceId}, (select coalesce(max(seq), 0) + 1 from folder_files where piece_id = ${pieceId}), 'DIRIGEANT', ${mime}, ${bytes.length}, ${sha(bytes)}) returning id`);
  await owner.db.execute(sql`insert into folder_file_contents (file_id, organization_id, content) values (${f!.id}, ${orgId}, ${bytes})`);
  await owner.db.execute(sql`update folder_pieces set status = 'RECUE' where id = ${pieceId}`);
  return f!.id;
}

async function signPiece(t: T, token: string, folderId: string, fileId: string) {
  const start = await req(t, "POST", `/folders/${folderId}/files/${fileId}/sign`, token);
  if (start.statusCode !== 201) return { start, signed: null };
  const doc = (await req(t, "GET", `/documents/${start.json().documentId}`, token)).json();
  const last = doc.versions.at(-1);
  const signed = await req(t, "POST", `/documents/${doc.id}/sign`, token, { baseSeq: last.seq, expectedSha256: last.sha256, expectedLatestSeq: last.seq, placements: [block] });
  return { start, signed, doc };
}

const files = (pieceId: string) =>
  owner.db.execute<{ seq: number; source: string; sha256: string; superseded: boolean }>(sql`
    select seq, source, sha256, superseded_at is not null as superseded from folder_files where piece_id = ${pieceId} order by seq`);

describe("signer une pièce du dossier", () => {
  it("la copie à signer est le fichier de la pièce ; la version signée revient dans la pièce avec son empreinte", async () => {
    const t = testServer(app.db);
    const s = await setup(t);
    const original = await pdf();
    const fileId = await put(s.orgId, s.pieceId, original);
    const { start, signed, doc } = await signPiece(t, s.token, s.folder.id, fileId);
    expect(start.statusCode).toBe(201);
    expect(doc.title).toBe("Contrat à signer");
    expect(doc.versions[0].sha256).toBe(sha(original));
    expect(signed!.statusCode).toBe(200);
    expect(signed!.json()).toMatchObject({ seq: 1, folder: "AJOUTE" });
    const rows = await files(s.pieceId);
    expect(rows.map((r) => [r.seq, r.source, r.superseded])).toEqual([
      [1, "DIRIGEANT", true],
      [2, "SIGNATURE", false],
    ]);
    expect(rows[1]!.sha256).toBe(signed!.json().sha256);
    const [p] = await owner.db.execute<{ status: string }>(sql`select status from folder_pieces where id = ${s.pieceId}`);
    expect(p!.status).toBe("RECUE");
    // Pas d'avis automatique sur sa propre version signée, ni de recontrôle proposé.
    const shown = (await req(t, "GET", `/folders/${s.folder.id}`, s.token)).json().pieces[0].files.at(-1);
    expect(shown).toMatchObject({ source: "SIGNATURE", aiStatus: "SAUTEE", canRecheck: false });
    // Signer 2 fois (en repartant de la pièce) : 2 versions signées dans la pièce.
    const again = await signPiece(t, s.token, s.folder.id, (await owner.db.execute<{ id: string }>(sql`select id from folder_files where piece_id = ${s.pieceId} and seq = 2`))[0]!.id);
    expect(again.signed!.json()).toMatchObject({ folder: "AJOUTE" });
    expect((await files(s.pieceId)).map((r) => r.source)).toEqual(["DIRIGEANT", "SIGNATURE", "SIGNATURE"]);
  });

  it("pièce acceptée : elle reste acceptée et l'acceptation couvre la version signée", async () => {
    const t = testServer(app.db);
    const s = await setup(t);
    const fileId = await put(s.orgId, s.pieceId, await pdf());
    expect((await req(t, "POST", `/folders/${s.folder.id}/pieces/${s.pieceId}/decision`, s.token, { decision: "ACCEPTER" })).statusCode).toBe(200);
    const { signed } = await signPiece(t, s.token, s.folder.id, fileId);
    expect(signed!.json()).toMatchObject({ folder: "AJOUTE" });
    const [p] = await owner.db.execute<{ status: string; through: number }>(sql`select status, accepted_through_seq as through from folder_pieces where id = ${s.pieceId}`);
    expect(p).toEqual({ status: "ACCEPTEE", through: 2 });
  });

  it("mêmes refus qu'à l'import : protégé → 400 PDF_PROTEGE ; photo → 400 FORMAT_REFUSE ; fichier inconnu → 404", async () => {
    const t = testServer(app.db);
    const s = await setup(t);
    const locked = await put(s.orgId, s.pieceId, await pdf((d) => d.encrypt({ userPassword: "", ownerPassword: "proprio", permissions: { modifying: false } })));
    const r1 = await req(t, "POST", `/folders/${s.folder.id}/files/${locked}/sign`, s.token);
    expect([r1.statusCode, r1.json()]).toEqual([400, { error: "PDF_PROTEGE" }]);
    const photo = await put(s.orgId, s.pieceId, PNG, "image/png");
    const r2 = await req(t, "POST", `/folders/${s.folder.id}/files/${photo}/sign`, s.token);
    expect([r2.statusCode, r2.json()]).toEqual([400, { error: "FORMAT_REFUSE" }]);
    expect((await req(t, "POST", `/folders/${s.folder.id}/files/${crypto.randomUUID()}/sign`, s.token)).statusCode).toBe(404);
  });

  it("pièce pleine ou dossier rangé : la signature est faite, sans retour dans le dossier, et la réponse le dit", async () => {
    const t = testServer(app.db);
    const s = await setup(t);
    let fileId = "";
    for (let i = 0; i < 10; i++) fileId = await put(s.orgId, s.pieceId, await pdf((d) => void d.setTitle(`v${i}`)));
    const full = await signPiece(t, s.token, s.folder.id, fileId);
    expect(full.signed!.statusCode).toBe(200);
    expect(full.signed!.json()).toMatchObject({ seq: 1, folder: "PAS_DE_PLACE" });
    expect((await files(s.pieceId)).filter((r) => r.source === "SIGNATURE")).toHaveLength(0);

    const s2 = await setup(t);
    const f2 = await put(s2.orgId, s2.pieceId, await pdf());
    const start = await req(t, "POST", `/folders/${s2.folder.id}/files/${f2}/sign`, s2.token);
    expect((await req(t, "POST", `/folders/${s2.folder.id}/archive`, s2.token, {})).statusCode).toBe(200);
    const doc = (await req(t, "GET", `/documents/${start.json().documentId}`, s2.token)).json();
    const v = doc.versions[0];
    const signed = await req(t, "POST", `/documents/${doc.id}/sign`, s2.token, { baseSeq: 0, expectedSha256: v.sha256, expectedLatestSeq: 0, placements: [block] });
    expect(signed.json()).toMatchObject({ seq: 1, folder: "DOSSIER_RANGE" });
  });

  it("relecture Fable : re-signer le même document remplace sa version précédente ; après « Faire refaire », rien ne revient dans la pièce", async () => {
    const t = testServer(app.db);
    const s = await setup(t);
    const fileId = await put(s.orgId, s.pieceId, await pdf());
    const first = await signPiece(t, s.token, s.folder.id, fileId);
    expect(first.signed!.json()).toMatchObject({ seq: 1, folder: "AJOUTE" });
    // Même document signé à nouveau depuis « Documents signés » : la version précédente est remplacée, pas empilée.
    const sign2 = await req(t, "POST", `/documents/${first.doc.id}/sign`, s.token, { baseSeq: 1, expectedSha256: first.signed!.json().sha256, expectedLatestSeq: 1, placements: [block] });
    expect(sign2.json()).toMatchObject({ seq: 2, folder: "AJOUTE" });
    expect((await files(s.pieceId)).map((r) => [r.source, r.superseded])).toEqual([
      ["DIRIGEANT", true],
      ["SIGNATURE", true],
      ["SIGNATURE", false],
    ]);
    // Le dirigeant fait refaire la pièce, puis re-signe le même document : la demande au client reste.
    expect((await req(t, "POST", `/folders/${s.folder.id}/pieces/${s.pieceId}/decision`, s.token, { decision: "REFAIRE", reason: "Signature du client manquante" })).statusCode).toBe(200);
    const sign3 = await req(t, "POST", `/documents/${first.doc.id}/sign`, s.token, { baseSeq: 2, expectedSha256: sign2.json().sha256, expectedLatestSeq: 2, placements: [block] });
    expect(sign3.json()).toMatchObject({ seq: 3, folder: "FICHIER_REMPLACE" });
    const [p] = await owner.db.execute<{ status: string; reason: string }>(sql`select status, redo_reason as reason from folder_pieces where id = ${s.pieceId}`);
    expect(p).toEqual({ status: "A_REFAIRE", reason: "Signature du client manquante" });
    expect((await files(s.pieceId)).filter((r) => !r.superseded)).toHaveLength(0);
  });

  it("relecture Fable : deux clics sur « Signer ce document » = un seul document ; fichier mis de côté → 409 ; salarié 403 ; autre entreprise 404", async () => {
    const t = testServer(app.db);
    const s = await setup(t);
    const fileId = await put(s.orgId, s.pieceId, await pdf());
    const a = await req(t, "POST", `/folders/${s.folder.id}/files/${fileId}/sign`, s.token);
    const b = await req(t, "POST", `/folders/${s.folder.id}/files/${fileId}/sign`, s.token);
    expect([a.statusCode, b.statusCode, b.json().documentId]).toEqual([201, 201, a.json().documentId]);
    await put(s.orgId, s.pieceId, await pdf((d) => void d.setTitle("v2")));
    await owner.db.execute(sql`update folder_files set superseded_at = now() where id = ${fileId}`);
    const old = await req(t, "POST", `/folders/${s.folder.id}/files/${fileId}/sign`, s.token);
    expect([old.statusCode, old.json()]).toEqual([409, { error: "FICHIER_REMPLACE" }]);
    const code = (await req(t, "POST", "/team/field-users", s.token, { displayName: "Léa" })).json().code as string;
    const field = (await t.server.inject({ method: "POST", url: "/auth/pair", payload: { code } })).json().token as string;
    expect((await req(t, "POST", `/folders/${s.folder.id}/files/${fileId}/sign`, field)).statusCode).toBe(403);
    const other = await setup(t);
    expect((await req(t, "POST", `/folders/${s.folder.id}/files/${fileId}/sign`, other.token)).statusCode).toBe(404);
  });
});
