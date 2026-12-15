import { createHash } from "node:crypto";
import { appDb, ownerDb } from "@timbak/db/testing";
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { outgoingServer, readyOrg, req, type OutT } from "../einvoice/outgoing-test-support.js";

/* T3.3 PR 2b, tâche 13 (ADR-042) — ranger une photo du terrain dans le dossier administratif de la mission. */
const app = appDb();
const owner = ownerDb();
afterAll(async () => {
  await app.close();
  await owner.close();
});

const jpeg = (pad = 100) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x04, 0xb0, 0x06, 0x40, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), Buffer.alloc(pad, 5), Buffer.from([0xff, 0xd9])]);
const webm = () => Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(100, 1)]);
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

async function field(t: OutT, admin: string) {
  const r = (await req(t, "POST", "/team/field-users", admin, { displayName: "Léa" })).json() as { userId: string; code: string };
  const token = (await t.server.inject({ method: "POST", url: "/auth/pair", payload: { code: r.code } })).json().token as string;
  return { userId: r.userId, token };
}
const send = (t: OutT, token: string, missionId: string, body: Buffer, type = "image/jpeg") =>
  t.server.inject({
    method: "POST",
    url: `/missions/${missionId}/reports`,
    headers: { authorization: `Bearer ${token}`, "content-type": type, "x-report-id": crypto.randomUUID(), "x-captured-at": new Date().toISOString(), ...(type.startsWith("audio") ? { "x-duration-ms": "2000" } : {}) },
    payload: body,
  });

async function setup(o: { folder?: boolean } = {}) {
  const t = outgoingServer(app.db);
  t.clock.now = new Date();
  const a = await readyOrg(t, owner, { connect: false });
  const f = await field(t, a.token);
  const missionId = (await req(t, "POST", "/missions", a.token, { title: "Pose chauffe-eau", place: "12 rue des Lilas", contactName: null, contactPhone: null, steps: [], assignees: [f.userId], clientId: a.clientId })).json().id as string;
  let folder: { id: string; pieces: { id: string; label: string }[] } | null = null;
  if (o.folder !== false) {
    const item = (label: string, accept = "LES_DEUX") => ({ label, instructions: "", accept, checks: ["LISIBLE"] });
    const list = (await req(t, "POST", "/piece-lists", a.token, { name: "Pose", items: [item("Photo après travaux"), item("Attestation", "PDF")], catalogItemIds: [] })).json();
    folder = (await req(t, "POST", "/folders", a.token, { clientId: a.clientId, listIds: [list.id], missionId })).json();
  }
  const photo = jpeg();
  const reportId = (await send(t, f.token, missionId, photo)).json().id as string;
  return { t, a, f, missionId, folder, photo, reportId };
}
const fileTo = (s: Awaited<ReturnType<typeof setup>>, reportId: string, pieceId: string, token = s.a.token) => req(s.t, "POST", `/missions/${s.missionId}/reports/${reportId}/file-to-folder`, token, { pieceId });

describe("photo du terrain rangée dans le dossier", () => {
  it("photo copiée à l'identique dans la pièce (source terrain), pièce reçue, avis en file ; la liste des dossiers de la mission la propose", async () => {
    const s = await setup();
    const listed = (await req(s.t, "GET", `/folders?missionId=${s.missionId}`, s.a.token)).json();
    expect(listed.map((x: { id: string }) => x.id)).toEqual([s.folder!.id]);
    const piece = s.folder!.pieces[0]!;
    const r = await fileTo(s, s.reportId, piece.id);
    expect(r.statusCode).toBe(201);
    const [row] = await owner.db.execute<{ source: string; sha256: string; ai: string; status: string }>(sql`
      select f.source, f.sha256, f.ai_status as ai, p.status from folder_files f join folder_pieces p on p.id = f.piece_id where f.id = ${r.json().fileId}`);
    expect(row).toEqual({ source: "TERRAIN", sha256: sha(s.photo), ai: "A_FAIRE", status: "RECUE" });
  });

  it("vocal → 400 ; photo effacée par la purge → 410 ; pièce qui n'accepte que les PDF → 400", async () => {
    const s = await setup();
    const vocal = (await send(s.t, s.f.token, s.missionId, webm(), "audio/webm")).json().id as string;
    expect([(await fileTo(s, vocal, s.folder!.pieces[0]!.id)).statusCode, (await fileTo(s, vocal, s.folder!.pieces[0]!.id)).json()]).toEqual([400, { error: "PAS_UNE_PHOTO" }]);
    const pdfOnly = await fileTo(s, s.reportId, s.folder!.pieces[1]!.id);
    expect([pdfOnly.statusCode, pdfOnly.json()]).toEqual([400, { error: "FORMAT_REFUSE" }]);
    await owner.db.execute(sql`update field_reports set purged_at = now() where id = ${s.reportId}`);
    await owner.db.execute(sql`update field_report_contents set content = null where report_id = ${s.reportId}`).catch(() => undefined);
    expect((await fileTo(s, s.reportId, s.folder!.pieces[0]!.id)).statusCode).toBe(410);
  });

  it("pièce d'un dossier qui n'est pas celui de la mission → 404 ; mission sans dossier → 404 ; salarié → 403", async () => {
    const s = await setup();
    const other = await setup();
    expect((await fileTo(s, s.reportId, other.folder!.pieces[0]!.id)).statusCode).toBe(404);
    const item = { label: "Autre", instructions: "", accept: "LES_DEUX", checks: ["LISIBLE"] };
    const list = (await req(s.t, "POST", "/piece-lists", s.a.token, { name: "Autre", items: [item], catalogItemIds: [] })).json();
    const loose = (await req(s.t, "POST", "/folders", s.a.token, { clientId: s.a.clientId, listIds: [list.id] })).json();
    expect((await fileTo(s, s.reportId, loose.pieces[0].id)).statusCode).toBe(404);
    const none = await setup({ folder: false });
    expect((await req(none.t, "GET", `/folders?missionId=${none.missionId}`, none.a.token)).json()).toEqual([]);
    expect((await fileTo(none, none.reportId, s.folder!.pieces[0]!.id)).statusCode).toBe(404);
    expect((await fileTo(s, s.reportId, s.folder!.pieces[0]!.id, s.f.token)).statusCode).toBe(403);
    // Autre entreprise : ni sa mission, ni sa photo, ni sa pièce.
    expect((await fileTo(s, s.reportId, s.folder!.pieces[0]!.id, other.a.token)).statusCode).toBe(404);
    expect((await req(other.t, "GET", `/folders?missionId=${s.missionId}`, other.a.token)).json()).toEqual([]);
  });
});
