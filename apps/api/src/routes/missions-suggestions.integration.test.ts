import { appDb, ownerDb } from "@timbak/db/testing";
import { adminReportSchema, FIELD_MISSION_KEYS } from "@timbak/shared";
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { runRouting, runTranscribe, type FieldEnqueue } from "../field-ai/jobs.js";
import { createFakeLlm } from "../providers/llm.js";
import { createFakeTranscriber } from "../providers/transcriber.js";
import { testServer } from "../test-support.js";

/*
 * T3.2 étape 2 (ADR-040) — mise en file à la création d'un vocal seulement ; cartes du dirigeant (appliquer, écarter),
 * relance unique ; le salarié n'atteint rien de tout cela.
 */
const app = appDb();
const owner = ownerDb();
afterAll(async () => {
  await app.close();
  await owner.close();
});

function queue(): FieldEnqueue & { calls: string[]; broken: boolean } {
  const q = {
    calls: [] as string[],
    broken: false,
    async transcribe(_o: string, id: string) {
      if (q.broken) throw new Error("redis");
      q.calls.push(`transcrire:${id}`);
    },
    async route(_o: string, id: string) {
      q.calls.push(`classer:${id}`);
    },
  };
  return q;
}
type T = ReturnType<typeof testServer>;
const req = (t: T, method: "GET" | "POST", url: string, token: string, payload?: object) =>
  t.server.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}) });
const webm = (pad = 100) => Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(pad, 1)]);
const jpeg = () => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x04, 0xb0, 0x06, 0x40, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), Buffer.alloc(100, 5)]);
const send = (t: T, token: string, missionId: string, body: Buffer, id = crypto.randomUUID(), vocal = true) =>
  t.server.inject({
    method: "POST",
    url: `/missions/${missionId}/reports`,
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": vocal ? "audio/webm" : "image/jpeg",
      "x-report-id": id,
      "x-captured-at": new Date().toISOString(),
      ...(vocal ? { "x-duration-ms": "3000" } : {}),
    },
    payload: body,
  });
const card = (value: object) => ({ step: { kind: "final", final: { summary: "Résumé", statusHint: null, incident: false, catalogItemId: null, ...value } } });

async function setup() {
  const q = queue();
  const t = testServer(app.db, new Date(), { fieldEnqueue: q });
  const email = `routeur-${crypto.randomUUID().slice(0, 8)}@exemple.fr`;
  await t.server.inject({ method: "POST", url: "/auth/signup", payload: { organizationName: "Plomberie", displayName: "Marie", email } });
  const code = (await t.waitForEmails(1)).at(-1)!.code;
  const admin = (await t.server.inject({ method: "POST", url: "/auth/login/verify", payload: { email, code } })).json().token as string;
  const orgId = (await req(t, "GET", "/me", admin)).json().organization.id as string;
  const pair = (await req(t, "POST", "/team/field-users", admin, { displayName: "Karim Payet" })).json() as { userId: string; code: string };
  const field = (await t.server.inject({ method: "POST", url: "/auth/pair", headers: { "x-forwarded-for": `10.9.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` }, payload: { code: pair.code } })).json().token as string;
  const mission = async () => (await req(t, "POST", "/missions", admin, { title: "Salle de bain", steps: ["Pose"], assignees: [pair.userId] })).json().id as string;
  /** Vocal envoyé par le salarié, mis par écrit et rangé (Gladia et Mistral simulés). */
  const vocalWithCard = async (m: string, reply: object, text = "Le chantier est terminé.") => {
    const id = crypto.randomUUID();
    expect((await send(t, field, m, webm(), id)).statusCode).toBe(201);
    const deps = { db: app.db, now: () => new Date(), transcriber: createFakeTranscriber(text), llm: createFakeLlm([card(reply)]), enqueue: q };
    await runTranscribe(deps, { orgId, reportId: id });
    await runRouting(deps, { orgId, reportId: id });
    const r = (await req(t, "GET", `/missions/${m}/reports`, admin)).json() as { id: string; suggestion: { id: string } | null }[];
    return { reportId: id, suggestionId: r.find((x) => x.id === id)!.suggestion!.id };
  };
  return { t, q, admin, field, orgId, mission, vocalWithCard };
}

describe("vocaux du terrain : mise en file et cartes du dirigeant", () => {
  it("vocal créé → une mise en file ; même vocal renvoyé → aucune ; photo → aucune ; le salarié reçoit les mêmes clés qu'avant", async () => {
    const s = await setup();
    const m = await s.mission();
    const id = crypto.randomUUID();
    const first = await send(s.t, s.field, m, webm(), id);
    expect(first.statusCode).toBe(201);
    expect(Object.keys(first.json()).sort()).toEqual(["capturedAt", "durationMs", "id", "kind", "purged", "receivedAt"]);
    expect((await send(s.t, s.field, m, webm(), id)).statusCode).toBe(200);
    expect((await send(s.t, s.field, m, jpeg(), crypto.randomUUID(), false)).statusCode).toBe(201);
    expect(s.q.calls).toEqual([`transcrire:${id}`]);
    const mine = (await req(s.t, "GET", `/field/missions/${m}`, s.field)).json();
    expect(Object.keys(mine).sort()).toEqual([...FIELD_MISSION_KEYS].sort());
    expect(JSON.stringify(mine)).not.toMatch(/transcript|suggestion/);
  });

  it("file en panne : l'envoi réussit quand même, le vocal attend le rattrapage", async () => {
    const s = await setup();
    s.q.broken = true;
    const m = await s.mission();
    const id = crypto.randomUUID();
    expect((await send(s.t, s.field, m, webm(), id)).statusCode).toBe(201);
    const [row] = await owner.db.execute<{ status: string }>(sql`select status from field_report_transcripts where report_id = ${id}`);
    expect(row?.status).toBe("A_FAIRE");
  });

  it("le salarié reçoit 403 sur le fil, les cartes et la relance", async () => {
    const s = await setup();
    const m = await s.mission();
    const c = await s.vocalWithCard(m, { intent: "PREUVE" });
    expect((await req(s.t, "GET", `/missions/${m}/reports`, s.field)).statusCode).toBe(403);
    expect((await req(s.t, "POST", `/missions/${m}/suggestions/${c.suggestionId}/apply`, s.field, { action: "NOTER" })).statusCode).toBe(403);
    expect((await req(s.t, "POST", `/missions/${m}/suggestions/${c.suggestionId}/dismiss`, s.field)).statusCode).toBe(403);
    expect((await req(s.t, "POST", `/missions/${m}/reports/${c.reportId}/transcript/retry`, s.field)).statusCode).toBe(403);
  });

  it("fil du dirigeant : texte et carte ; « À regarder » sur la liste", async () => {
    const s = await setup();
    const m = await s.mission();
    await s.vocalWithCard(m, { intent: "OPPORTUNITE", summary: "Devis terrasse demandé" });
    const list = (await req(s.t, "GET", `/missions/${m}/reports`, s.admin)).json();
    expect(adminReportSchema.parse(list[0])).toMatchObject({
      authorName: "Karim Payet",
      transcript: { status: "FAITE", text: "Le chantier est terminé.", canRetry: false },
      suggestion: { intent: "OPPORTUNITE", summary: "Devis terrasse demandé", state: "PROPOSEE" },
    });
    const missions = (await req(s.t, "GET", "/missions?state=OPEN", s.admin)).json() as { id: string; toReview: boolean }[];
    expect(missions.find((x) => x.id === m)?.toReview).toBe(true);
  });

  it("« Marquer terminé » : mission terminée et carte faite d'un coup ; deuxième clic → 409", async () => {
    const s = await setup();
    const m = await s.mission();
    await req(s.t, "POST", `/missions/${m}/status`, s.admin, { to: "COMMENCEE" });
    const c = await s.vocalWithCard(m, { intent: "STATUT", statusHint: "TERMINEE" });
    const r = await req(s.t, "POST", `/missions/${m}/suggestions/${c.suggestionId}/apply`, s.admin, { action: "MARQUER_TERMINEE" });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ mission: { status: "TERMINEE", toReview: false }, suggestion: { state: "FAITE" } });
    const again = await req(s.t, "POST", `/missions/${m}/suggestions/${c.suggestionId}/apply`, s.admin, { action: "MARQUER_TERMINEE" });
    expect([again.statusCode, again.json().error]).toEqual([409, "DEJA_DECIDEE"]);
  });

  it("carte Statut périmée (mission annulée entre-temps) → 409, rien ne change", async () => {
    const s = await setup();
    const m = await s.mission();
    const c = await s.vocalWithCard(m, { intent: "STATUT", statusHint: "COMMENCEE" });
    await req(s.t, "POST", `/missions/${m}/status`, s.admin, { to: "ANNULEE" });
    const r = await req(s.t, "POST", `/missions/${m}/suggestions/${c.suggestionId}/apply`, s.admin, { action: "MARQUER_COMMENCEE" });
    expect([r.statusCode, r.json().error]).toEqual([409, "STATUT_IMPOSSIBLE"]);
    expect((await req(s.t, "GET", `/missions/${m}`, s.admin)).json().status).toBe("ANNULEE");
    expect((await req(s.t, "POST", `/missions/${m}/suggestions/${c.suggestionId}/dismiss`, s.admin)).json()).toMatchObject({ state: "ECARTEE" });
  });

  it("carte Statut affichée « C'est noté » : notée sans jamais toucher au statut (revue I1)", async () => {
    const s = await setup();
    const m = await s.mission();
    await req(s.t, "POST", `/missions/${m}/status`, s.admin, { to: "COMMENCEE" });
    // Indication absente (« on est en retard »), indication déjà vraie, mission terminée par une autre carte.
    const sansIndication = await s.vocalWithCard(m, { intent: "STATUT", statusHint: null });
    const dejaCommencee = await s.vocalWithCard(m, { intent: "STATUT", statusHint: "COMMENCEE" });
    const fin1 = await s.vocalWithCard(m, { intent: "STATUT", statusHint: "TERMINEE" });
    const fin2 = await s.vocalWithCard(m, { intent: "STATUT", statusHint: "TERMINEE" });
    for (const c of [sansIndication, dejaCommencee]) {
      const r = await req(s.t, "POST", `/missions/${m}/suggestions/${c.suggestionId}/apply`, s.admin, { action: "NOTER" });
      expect([r.statusCode, r.json().suggestion?.state, r.json().mission]).toEqual([200, "FAITE", null]);
    }
    expect((await req(s.t, "POST", `/missions/${m}/suggestions/${fin1.suggestionId}/apply`, s.admin, { action: "MARQUER_TERMINEE" })).statusCode).toBe(200);
    expect((await req(s.t, "POST", `/missions/${m}/suggestions/${fin2.suggestionId}/apply`, s.admin, { action: "NOTER" })).json()).toMatchObject({ suggestion: { state: "FAITE" } });
    expect((await req(s.t, "GET", `/missions/${m}`, s.admin)).json()).toMatchObject({ status: "TERMINEE", toReview: false });
  });

  it("« C'est noté » affiché sur un onglet périmé alors que la mission a été rouverte : le statut ne change jamais (revue I1)", async () => {
    const s = await setup();
    const m = await s.mission();
    await req(s.t, "POST", `/missions/${m}/status`, s.admin, { to: "COMMENCEE" });
    const c = await s.vocalWithCard(m, { intent: "STATUT", statusHint: "TERMINEE" });
    const r = await req(s.t, "POST", `/missions/${m}/suggestions/${c.suggestionId}/apply`, s.admin, { action: "NOTER" });
    expect(r.json()).toMatchObject({ mission: null, suggestion: { state: "FAITE" } });
    expect((await req(s.t, "GET", `/missions/${m}`, s.admin)).json().status).toBe("COMMENCEE");
  });

  it("action absente, inconnue, ou qui ne correspond pas à la carte → refus, rien ne change (revue I1)", async () => {
    const s = await setup();
    const m = await s.mission();
    await req(s.t, "POST", `/missions/${m}/status`, s.admin, { to: "COMMENCEE" });
    const statut = await s.vocalWithCard(m, { intent: "STATUT", statusHint: "TERMINEE" });
    const preuve = await s.vocalWithCard(m, { intent: "PREUVE" });
    expect((await req(s.t, "POST", `/missions/${m}/suggestions/${statut.suggestionId}/apply`, s.admin, {})).statusCode).toBe(400);
    expect((await req(s.t, "POST", `/missions/${m}/suggestions/${statut.suggestionId}/apply`, s.admin, { action: "SUPPRIMER" })).statusCode).toBe(400);
    expect((await req(s.t, "POST", `/missions/${m}/suggestions/${statut.suggestionId}/apply`, s.admin, { action: "MARQUER_COMMENCEE" })).json()).toEqual({ error: "STATUT_IMPOSSIBLE" });
    expect((await req(s.t, "POST", `/missions/${m}/suggestions/${preuve.suggestionId}/apply`, s.admin, { action: "MARQUER_TERMINEE" })).json()).toEqual({ error: "STATUT_IMPOSSIBLE" });
    expect((await req(s.t, "GET", `/missions/${m}`, s.admin)).json()).toMatchObject({ status: "COMMENCEE", toReview: true });
  });

  it("autre entreprise ou autre mission → 404", async () => {
    const s = await setup();
    const o = await setup();
    const m = await s.mission();
    const c = await s.vocalWithCard(m, { intent: "PREUVE" });
    expect((await req(o.t, "POST", `/missions/${m}/suggestions/${c.suggestionId}/apply`, o.admin, { action: "NOTER" })).statusCode).toBe(404);
    const other = await s.mission();
    expect((await req(s.t, "POST", `/missions/${other}/suggestions/${c.suggestionId}/dismiss`, s.admin)).statusCode).toBe(404);
    expect((await req(s.t, "POST", `/missions/${other}/reports/${c.reportId}/transcript/retry`, s.admin)).statusCode).toBe(404);
    expect((await req(o.t, "POST", `/missions/${m}/reports/${c.reportId}/transcript/retry`, o.admin)).statusCode).toBe(404);
  });

  it("« Réessayer » : deux clics simultanés → un 202 et un 409 ; vocal pas en échec → 409", async () => {
    const s = await setup();
    const m = await s.mission();
    const id = crypto.randomUUID();
    await send(s.t, s.field, m, webm(), id);
    expect((await req(s.t, "POST", `/missions/${m}/reports/${id}/transcript/retry`, s.admin)).json()).toEqual({ error: "PAS_EN_ECHEC" });
    await runTranscribe(
      { db: app.db, now: () => new Date(), transcriber: { model: "solaria-3", transcribe: async () => ({ ok: false, reason: "REFUS" }) }, llm: null, enqueue: s.q },
      { orgId: s.orgId, reportId: id },
    );
    const before = s.q.calls.length;
    const r = await Promise.all([1, 2].map(() => req(s.t, "POST", `/missions/${m}/reports/${id}/transcript/retry`, s.admin)));
    expect(r.map((x) => x.statusCode).sort()).toEqual([202, 409]);
    expect(s.q.calls.slice(before)).toEqual([`transcrire:${id}`]);
  });
});
