import { createHash } from "node:crypto";
import { insertReport, PostgresMediaStore, purgeReportContent, withOrgContext } from "@timbak/db";
import { appDb, ownerDb, seedSignedQuote } from "@timbak/db/testing";
import { adminMissionSchema, adminReportSchema } from "@timbak/shared";
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { outgoingServer, readyOrg, req, type OutT } from "../einvoice/outgoing-test-support.js";

/* T3.1 (ADR-038) — routes Missions du dirigeant : parcours complet, salarié refusé, isolation, brouillon sans prix. */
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
  const a = await readyOrg(t, owner, { connect: false });
  const f = await field(t, a.token);
  return { t, ...a, field: f };
}
const store = new PostgresMediaStore();
const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 3)]);

describe("Missions : routes du dirigeant", () => {
  it("parcours complet : créer, lire, modifier, assigner, changer le statut, lister, rouvrir", async () => {
    const { t, token, field: f } = await setup();
    const c = await req(t, "POST", "/missions", token, { title: "Salle de bain Martin", place: "12 rue des Lilas\n2e étage", steps: ["Dépose", "Pose"], scheduledOn: "2026-12-15", assignees: [f.userId] });
    expect(c.statusCode).toBe(201);
    const id = c.json().id as string;
    const m = adminMissionSchema.parse((await req(t, "GET", `/missions/${id}`, token)).json());
    expect(m).toMatchObject({ title: "Salle de bain Martin", status: "A_FAIRE", place: "12 rue des Lilas\n2e étage" });
    expect(m.assignees.map((x) => x.name)).toEqual(["Léa"]);

    const u = await req(t, "PUT", `/missions/${id}`, token, { title: "Salle de bain Martin (étage)", steps: ["Dépose"] });
    expect(u.statusCode).toBe(200);
    expect(u.json().steps).toEqual(["Dépose"]);
    expect((await req(t, "PUT", `/missions/${id}/assignees`, token, { userIds: [] })).statusCode).toBe(200);
    expect((await req(t, "GET", `/missions/${id}`, token)).json().assignees).toEqual([]);

    expect((await req(t, "POST", `/missions/${id}/status`, token, { to: "TERMINEE" })).json().status).toBe("TERMINEE");
    expect((await req(t, "GET", "/missions?state=CLOSED", token)).json().map((x: { id: string }) => x.id)).toContain(id);
    expect((await req(t, "GET", "/missions?state=OPEN", token)).json().map((x: { id: string }) => x.id)).not.toContain(id);
    const shut = await req(t, "PUT", `/missions/${id}`, token, { title: "X", steps: [] });
    expect([shut.statusCode, shut.json().error]).toEqual([409, "FERMEE"]);
    const no = await req(t, "POST", `/missions/${id}/status`, token, { to: "ANNULEE" });
    expect([no.statusCode, no.json().error]).toEqual([409, "TRANSITION_INTERDITE"]);
    expect((await req(t, "POST", `/missions/${id}/status`, token, { to: "COMMENCEE" })).json().status).toBe("COMMENCEE");
  });

  it("heure et durée (T4.1) : instant calculé au fuseau du territoire ; date changée sans heure : heure gardée", async () => {
    const { t, token, orgId, field: f } = await setup();
    // Métropole en juillet (UTC+2) : 08:30 → 06:30Z.
    const p = (await req(t, "POST", "/missions", token, { title: "Été", steps: [], scheduledOn: "2026-07-15", startTime: "08:30", durationMinutes: 90, assignees: [f.userId] })).json().id as string;
    expect(adminMissionSchema.parse((await req(t, "GET", `/missions/${p}`, token)).json())).toMatchObject({ startsAt: "2026-07-15T06:30:00.000Z", startTime: "08:30", durationMinutes: 90, endsOn: null });
    // Date changée sans heure : 08:30 gardé, en hiver (UTC+1) → 07:30Z ; `null` retire l'heure.
    const moved = (await req(t, "PUT", `/missions/${p}`, token, { title: "Été", steps: [], scheduledOn: "2026-12-17" })).json();
    expect(moved).toMatchObject({ startsAt: "2026-12-17T07:30:00.000Z", startTime: "08:30", durationMinutes: 90 });
    const cleared = (await req(t, "PUT", `/missions/${p}`, token, { title: "Été", steps: [], scheduledOn: "2026-12-17", startTime: null, endsOn: "2026-12-19" })).json();
    expect(cleared).toMatchObject({ startsAt: null, startTime: null, durationMinutes: null, endsOn: "2026-12-19" });
    // Dernier jour envoyé sans heure (heure absente) : l'heure posée part, le dernier jour est gardé.
    await req(t, "PUT", `/missions/${p}`, token, { title: "Été", steps: [], scheduledOn: "2026-12-17", startTime: "08:30", durationMinutes: 60 });
    const spanned = (await req(t, "PUT", `/missions/${p}`, token, { title: "Été", steps: [], scheduledOn: "2026-12-17", endsOn: "2026-12-18" })).json();
    expect(spanned).toMatchObject({ startsAt: null, startTime: null, durationMinutes: null, endsOn: "2026-12-18" });
    await req(t, "PUT", `/missions/${p}`, token, { title: "Été", steps: [], scheduledOn: "2026-12-17", endsOn: "2026-12-19" });
    // La Réunion (UTC+4) : 08:30 → 04:30Z.
    await owner.db.execute(sql`insert into organization_tax_settings (organization_id, territory, is_micro, micro_activity, cfp_category, vl_option, activity_start, charges_vat, declaration_period, confirmed_rates, confirmed_by, confirmed_at)
      select organization_id, 'REUNION', is_micro, micro_activity, cfp_category, vl_option, activity_start, charges_vat, declaration_period, confirmed_rates, confirmed_by, now() + interval '1 second'
      from organization_tax_settings where organization_id = ${orgId}`);
    const r = (await req(t, "POST", "/missions", token, { title: "Réunion", steps: [], scheduledOn: "2026-12-17", startTime: "08:30" })).json().id as string;
    expect((await req(t, "GET", `/missions/${r}`, token)).json()).toMatchObject({ startsAt: "2026-12-17T04:30:00.000Z", startTime: "08:30", durationMinutes: null });
    // Le salarié reçoit l'heure de sa mission, pas celle d'une autre.
    const mine = (await t.server.inject({ method: "GET", url: `/field/missions/${p}`, headers: { authorization: `Bearer ${f.token}` } })).json();
    expect(mine).toMatchObject({ startsAt: null, durationMinutes: null, endsOn: "2026-12-19" });
    expect((await t.server.inject({ method: "GET", url: `/field/missions/${r}`, headers: { authorization: `Bearer ${f.token}` } })).statusCode).toBe(404);
  });

  it("heure et durée refusées : heure sans date, dernier jour avec heure, durée hors limites", async () => {
    const { t, token } = await setup();
    const bad = async (b: object) => (await req(t, "POST", "/missions", token, { title: "X", steps: [], ...b })).statusCode;
    expect(await bad({ startTime: "08:30" })).toBe(400);
    expect(await bad({ scheduledOn: "2026-12-17", startTime: "08:30", endsOn: "2026-12-18" })).toBe(400);
    expect(await bad({ scheduledOn: "2026-12-17", startTime: "08:30", durationMinutes: 5 })).toBe(400);
    expect(await bad({ scheduledOn: "2026-12-17", durationMinutes: 60 })).toBe(400);
    expect(await bad({ scheduledOn: "2026-12-17", startsAt: "2026-12-17T04:30:00Z" })).toBe(400);
  });

  it("entrées refusées : titre vide, clé inconnue, salarié invalide, identifiant mal formé", async () => {
    const { t, token, userId } = await setup();
    expect((await req(t, "POST", "/missions", token, { title: "", steps: [] })).statusCode).toBe(400);
    expect((await req(t, "POST", "/missions", token, { title: "X", steps: [], amountCents: 5 })).statusCode).toBe(400);
    const r = await req(t, "POST", "/missions", token, { title: "X", steps: [], assignees: [userId] });
    expect([r.statusCode, r.json().error]).toEqual([400, "SALARIE_INVALIDE"]);
    expect((await req(t, "GET", "/missions?state=OPEN", token)).json()).toEqual([]);
    expect((await req(t, "GET", "/missions/pas-un-id", token)).statusCode).toBe(400);
    expect((await req(t, "GET", "/missions?state=TOUT", token)).statusCode).toBe(400);
  });

  it("le salarié reçoit 403 sur chaque route du dirigeant ; une autre entreprise reçoit 404", async () => {
    const { t, token, field: f } = await setup();
    const id = (await req(t, "POST", "/missions", token, { title: "Chantier", steps: [], assignees: [f.userId] })).json().id as string;
    const rid = crypto.randomUUID();
    const calls: [("GET" | "POST" | "PUT"), string, object?][] = [
      ["GET", "/missions?state=OPEN"],
      ["POST", "/missions", { title: "X", steps: [] }],
      ["GET", `/missions/${id}`],
      ["PUT", `/missions/${id}`, { title: "X", steps: [] }],
      ["POST", `/missions/${id}/status`, { to: "COMMENCEE" }],
      ["PUT", `/missions/${id}/assignees`, { userIds: [] }],
      ["GET", `/quotes/${rid}/mission-draft`],
      ["GET", `/missions/${id}/reports`],
      ["GET", `/missions/${id}/reports/${rid}/content`],
    ];
    for (const [method, url, body] of calls) expect([url, (await req(t, method, url, f.token, body)).statusCode]).toEqual([url, 403]);
    const other = await readyOrg(t, owner, { connect: false });
    expect((await req(t, "GET", `/missions/${id}`, other.token)).statusCode).toBe(404);
    expect((await req(t, "PUT", `/missions/${id}`, other.token, { title: "X", steps: [] })).statusCode).toBe(404);
    expect((await req(t, "POST", `/missions/${id}/status`, other.token, { to: "COMMENCEE" })).statusCode).toBe(404);
    expect((await req(t, "GET", `/missions/${id}/reports`, other.token)).statusCode).toBe(404);
  });

  it("brouillon depuis un devis : 404 s'il n'est pas accepté ; aucune clé de montant dans la réponse", async () => {
    const { t, token, orgId, userId, field: f } = await setup();
    const q = await seedSignedQuote(app, { orgId, adminId: userId, fieldId: f.userId }, { now: new Date("2026-12-14T09:00:00Z") });
    expect((await req(t, "GET", `/quotes/${q.quoteId}/mission-draft`, token)).statusCode).toBe(404);
    expect((await req(t, "POST", `/quotes/${q.quoteId}/accept`, token)).statusCode).toBe(200);
    const d = await req(t, "GET", `/quotes/${q.quoteId}/mission-draft`, token);
    expect(d.statusCode).toBe(200);
    expect(d.json()).toEqual({
      title: "Mme Payet",
      clientId: q.clientId,
      quoteId: q.quoteId,
      place: "1 chemin, 97410 Saint-Pierre",
      contactName: "Mme Payet",
      contactPhone: null,
      steps: ["Radiateur 1500 W"],
    });
    expect(d.body.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<id>")).not.toMatch(/Cents|qty|18900|189/i);
    const c = await req(t, "POST", "/missions", token, d.json());
    expect(c.statusCode).toBe(201);
    expect((await req(t, "GET", `/missions/${c.json().id}`, token)).json().quoteNumber).toBe(q.number);
  });

  it("fil des remontées et fichier : type d'origine, pas de cache ; 410 après la purge", async () => {
    const { t, token, orgId, userId, field: f } = await setup();
    const id = (await req(t, "POST", "/missions", token, { title: "Chantier", steps: [], assignees: [f.userId] })).json().id as string;
    const rid = crypto.randomUUID();
    await withOrgContext(app.db, { orgId, userId: f.userId, role: "FIELD" }, (tx) =>
      insertReport(tx, { id: rid, missionId: id, authorId: f.userId, kind: "PHOTO", mime: "image/jpeg", byteSize: jpeg.length, durationMs: null, sha256: createHash("sha256").update(jpeg).digest(), capturedAt: new Date() }, jpeg, store),
    );
    const list = (await req(t, "GET", `/missions/${id}/reports`, token)).json() as unknown[];
    expect(list.map((x) => adminReportSchema.parse(x).authorName)).toEqual(["Léa"]);
    const file = await req(t, "GET", `/missions/${id}/reports/${rid}/content`, token);
    expect(file.statusCode).toBe(200);
    expect(file.headers["content-type"]).toBe("image/jpeg");
    expect(file.headers["cache-control"]).toBe("private, no-store");
    expect(file.rawPayload.equals(jpeg)).toBe(true);
    expect((await req(t, "GET", `/missions/${id}/reports/${crypto.randomUUID()}/content`, token)).statusCode).toBe(404);

    await withOrgContext(app.db, { orgId, userId, role: "SYSTEM" }, (tx) => purgeReportContent(tx, rid, new Date(), store));
    const gone = await req(t, "GET", `/missions/${id}/reports/${rid}/content`, token);
    expect([gone.statusCode, gone.json().error]).toEqual([410, "EFFACEE"]);
    expect((await req(t, "GET", `/missions/${id}/reports`, token)).json()[0].purged).toBe(true);
  });
});
