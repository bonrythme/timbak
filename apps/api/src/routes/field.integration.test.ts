import { appDb, ownerDb } from "@timbak/db/testing";
import { FIELD_MISSION_KEYS, fieldMissionSchema } from "@timbak/shared";
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { outgoingServer, readyOrg, req, type OutT } from "../einvoice/outgoing-test-support.js";

/* T3.1 (ADR-038) — routes du salarié (/field/missions) et envoi des photos et vocaux. */
const app = appDb();
const owner = ownerDb();
afterAll(async () => {
  await app.close();
  await owner.close();
});

async function field(t: OutT, admin: string, displayName = "Léa") {
  const r = (await req(t, "POST", "/team/field-users", admin, { displayName })).json() as { userId: string; code: string };
  const token = (await t.server.inject({ method: "POST", url: "/auth/pair", payload: { code: r.code } })).json().token as string;
  return { userId: r.userId, token };
}
async function setup() {
  const t = outgoingServer(app.db);
  t.clock.now = new Date();
  const a = await readyOrg(t, owner, { connect: false });
  await owner.db.execute(sql`update organizations set trade_pack = 'CHANTIER' where id = ${a.orgId}`);
  const f = await field(t, a.token);
  const mission = async (assignees: string[] = [f.userId], extra: object = {}) =>
    (await req(t, "POST", "/missions", a.token, { title: "Salle de bain Martin", place: "12 rue des Lilas", contactName: "Mme Martin", contactPhone: "0612345678", steps: ["Dépose"], assignees, ...extra })).json().id as string;
  return { t, ...a, field: f, mission };
}

/** JPEG minimal : SOI, SOF0 (hauteur, largeur), remplissage. */
const jpeg = (w = 1600, h = 1200, pad = 100) =>
  Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 0xff, w >> 8, w & 0xff, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), Buffer.alloc(pad, 5)]);
const webm = (pad = 100) => Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(pad, 1)]);

const send = (t: OutT, token: string, missionId: string, body: Buffer, o: { type?: string; id?: string; capturedAt?: string; durationMs?: number | null } = {}) =>
  t.server.inject({
    method: "POST",
    url: `/missions/${missionId}/reports`,
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": o.type ?? "image/jpeg",
      "x-report-id": o.id ?? crypto.randomUUID(),
      "x-captured-at": o.capturedAt ?? new Date().toISOString(),
      ...(o.durationMs != null ? { "x-duration-ms": String(o.durationMs) } : {}),
    },
    payload: body,
  });

describe("Mode Terrain : routes du salarié", () => {
  it("le salarié reçoit seulement les clés prévues, jamais client, devis ni montant ; le dirigeant reçoit 403", async () => {
    const { t, token, field: f, mission } = await setup();
    const id = await mission();
    const list = await req(t, "GET", "/field/missions", f.token);
    expect(list.statusCode).toBe(200);
    const one = list.json().find((x: { id: string }) => x.id === id);
    expect(Object.keys(one).sort()).toEqual([...FIELD_MISSION_KEYS].sort());
    expect(fieldMissionSchema.parse(one)).toMatchObject({ label: "Chantier", title: "Salle de bain Martin", contactPhone: "0612345678" });
    const detail = await req(t, "GET", `/field/missions/${id}`, f.token);
    expect(Object.keys(detail.json()).sort()).toEqual([...FIELD_MISSION_KEYS].sort());
    expect(detail.body).not.toMatch(/clientId|quoteId|Cents|€/);
    expect((await req(t, "GET", "/field/missions", token)).statusCode).toBe(403);
    expect((await req(t, "GET", `/field/missions/${id}`, token)).statusCode).toBe(403);
  });

  it("mission d'un collègue ou d'une autre entreprise → 404 ; mission close → 404 pour le salarié", async () => {
    const { t, token, field: f, mission } = await setup();
    const k = await field(t, token, "Karim");
    const theirs = await mission([k.userId]);
    expect((await req(t, "GET", `/field/missions/${theirs}`, f.token)).statusCode).toBe(404);
    expect((await send(t, f.token, theirs, jpeg())).statusCode).toBe(404);
    expect((await req(t, "GET", "/field/missions", f.token)).json().map((x: { id: string }) => x.id)).not.toContain(theirs);
    const mine = await mission();
    await req(t, "POST", `/missions/${mine}/status`, token, { to: "ANNULEE" });
    expect((await req(t, "GET", `/field/missions/${mine}`, f.token)).statusCode).toBe(404);
    expect((await req(t, "GET", "/field/missions", f.token)).json().map((x: { id: string }) => x.id)).not.toContain(mine);
    const other = await setup();
    expect((await req(other.t, "GET", `/field/missions/${mine}`, other.field.token)).statusCode).toBe(404);
  });

  it("envoi photo et vocal (type avec « ;codecs ») ; renvoi du même envoi → 200 sans doublon ; autre contenu → 409", async () => {
    const { t, field: f, mission } = await setup();
    const id = await mission();
    const rid = crypto.randomUUID();
    const p = await send(t, f.token, id, jpeg(), { id: rid });
    expect(p.statusCode).toBe(201);
    expect(p.json()).toMatchObject({ id: rid, kind: "PHOTO", purged: false });
    expect((await send(t, f.token, id, jpeg(), { id: rid })).statusCode).toBe(200);
    const c = await send(t, f.token, id, jpeg(1000, 800), { id: rid });
    expect([c.statusCode, c.json().error]).toEqual([409, "CONFLIT"]);
    const v = await send(t, f.token, id, webm(), { type: "audio/webm;codecs=opus", durationMs: 35_000 });
    expect(v.statusCode).toBe(201);
    expect(v.json()).toMatchObject({ kind: "VOCAL", durationMs: 35_000 });
    const mine = (await req(t, "GET", `/field/missions/${id}`, f.token)).json().myReports;
    expect(mine).toHaveLength(2);
  });

  it("fichiers refusés : type menteur, trop gros, trop grand, sans durée ou trop long, en-têtes manquants ou hors bornes", async () => {
    const { t, field: f, mission } = await setup();
    const id = await mission();
    const err = async (r: Promise<{ statusCode: number; json: () => { error: string } }>) => {
      const x = await r;
      return [x.statusCode, x.json().error];
    };
    expect(await err(send(t, f.token, id, Buffer.from("%PDF-1.7 bonjour"), { type: "image/jpeg" }))).toEqual([415, "FICHIER_INVALIDE"]);
    expect(await err(send(t, f.token, id, jpeg(), { type: "audio/webm", durationMs: 1000 }))).toEqual([415, "FICHIER_INVALIDE"]);
    expect((await send(t, f.token, id, Buffer.from("x"), { type: "application/pdf" })).statusCode).toBe(415);
    expect(await err(send(t, f.token, id, jpeg(1600, 1200, 1_600_000)))).toEqual([413, "TROP_GROS"]);
    expect(await err(send(t, f.token, id, webm(3_200_000), { type: "audio/webm", durationMs: 1000 }))).toEqual([413, "TROP_GROS"]);
    expect(await err(send(t, f.token, id, jpeg(2400, 1200)))).toEqual([400, "PHOTO_TROP_GRANDE"]);
    expect(await err(send(t, f.token, id, webm(), { type: "audio/webm" }))).toEqual([400, "DONNEES_INVALIDES"]);
    expect(await err(send(t, f.token, id, webm(), { type: "audio/webm", durationMs: 120_001 }))).toEqual([400, "TROP_LONG"]);
    expect(await err(send(t, f.token, id, jpeg(), { id: "pas-un-id" }))).toEqual([400, "DONNEES_INVALIDES"]);
    expect(await err(send(t, f.token, id, jpeg(), { capturedAt: new Date(Date.now() + 3_600_000).toISOString() }))).toEqual([400, "HEURE_FUTURE"]);
    expect(await err(send(t, f.token, id, jpeg(), { capturedAt: new Date(Date.now() + 11 * 60_000).toISOString() }))).toEqual([400, "HEURE_FUTURE"]);
    expect(await err(send(t, f.token, id, jpeg(), { capturedAt: new Date(Date.now() - 8 * 86_400_000).toISOString() }))).toEqual([400, "TROP_ANCIENNE"]);
    expect(await err(send(t, f.token, id, jpeg(), { capturedAt: "hier" }))).toEqual([400, "DONNEES_INVALIDES"]);
    expect(await err(send(t, f.token, id, jpeg(), { durationMs: 1000 }))).toEqual([400, "DONNEES_INVALIDES"]);
    expect((await req(t, "GET", `/field/missions/${id}`, f.token)).json().myReports).toEqual([]);
  });

  it("le dirigeant envoie aussi ; mission close → 409 FERMEE ; salarié désactivé → 401", async () => {
    const { t, token, field: f, mission } = await setup();
    const id = await mission();
    expect((await send(t, token, id, jpeg())).statusCode).toBe(201);
    await req(t, "POST", `/team/${f.userId}/disable`, token);
    expect((await send(t, f.token, id, jpeg())).statusCode).toBe(401);
    expect((await req(t, "GET", "/field/missions", f.token)).statusCode).toBe(401);
    await req(t, "POST", `/missions/${id}/status`, token, { to: "TERMINEE" });
    const r = await send(t, token, id, jpeg());
    expect([r.statusCode, r.json().error]).toEqual([409, "FERMEE"]);
  });

  it("au-delà de 60 envois par heure et par personne → 429 TROP_D_ENVOIS", async () => {
    const { t, field: f, mission } = await setup();
    const id = await mission();
    for (let i = 0; i < 60; i++) expect((await send(t, f.token, id, jpeg(1600, 1200, i + 1))).statusCode).toBe(201);
    const r = await send(t, f.token, id, jpeg(1600, 1200, 999));
    expect([r.statusCode, r.json().error]).toEqual([429, "TROP_D_ENVOIS"]);
    // T3.2 : l'appareil fait une pause jusqu'à la sortie du plus ancien envoi de l'heure glissante.
    const wait = Number(r.headers["retry-after"]);
    expect(Number.isInteger(wait)).toBe(true);
    expect(wait).toBeGreaterThanOrEqual(1);
    expect(wait).toBeLessThanOrEqual(3600);
  });
});
