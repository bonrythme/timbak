import { pendingActions, putWorkTime, withOrgContext } from "@timbak/db";
import { appDb, ownerDb } from "@timbak/db/testing";
import { eq, sql } from "drizzle-orm";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { processActionJob } from "../actions/process-job.js";
import type { Llm } from "../providers/llm.js";
import { testServer } from "../test-support.js";

/* T4.2 (ADR-046) — accueil : jour du briefing et du radar, faits du radar, masquage, message de report. */
const app = appDb();
const owner = ownerDb();
afterAll(async () => {
  await app.close();
  await owner.close();
});

// Mercredi 16/12/2026 à Paris (heure d'hiver : UTC+1).
const at = (iso: string) => new Date(iso);
type T = ReturnType<typeof testServer>;
const ip = () => `10.9.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
const req = (t: T, method: "GET" | "POST" | "PUT", url: string, token: string, payload?: object) =>
  t.server.inject({ method, url, headers: { authorization: `Bearer ${token}` }, remoteAddress: ip(), ...(payload ? { payload } : {}) });

/** Assistant qui échoue s'il est appelé : l'accueil n'en a jamais besoin (zéro appel, Nicolas 16/12). */
const forbiddenLlm: Llm & { calls: number } = {
  model: "interdit",
  calls: 0,
  async complete() {
    forbiddenLlm.calls++;
    throw new Error("assistant appelé par l'accueil");
  },
};

const server = (start: Date) => testServer(app.db, new Date(start), { llm: forbiddenLlm });

async function signup(t: T) {
  const email = `accueil-${crypto.randomUUID().slice(0, 8)}@exemple.fr`;
  const before = t.email.sent.length;
  const remoteAddress = ip();
  await t.server.inject({ method: "POST", url: "/auth/signup", remoteAddress, payload: { organizationName: "Carrelage du Sud", displayName: "Paul", email } });
  const code = (await t.waitForEmails(before + 1)).filter((m) => m.to === email).at(-1)!.code;
  const token = (await t.server.inject({ method: "POST", url: "/auth/login/verify", remoteAddress, payload: { email, code } })).json().token as string;
  const me = (await req(t, "GET", "/me", token)).json();
  const orgId = me.organization.id as string;
  const userId = me.user.id as string;
  await withOrgContext(app.db, { orgId, userId, role: "ADMIN" }, (tx) => putWorkTime(tx, { workDays: ["MON", "TUE", "WED", "THU", "FRI"], workHours: { start: "08:00", end: "17:00" } }, { userId, now: t.clock.now }));
  await owner.db.execute(sql`update organizations set trade_pack = 'CHANTIER' where id = ${orgId}`);
  const r = (await req(t, "POST", "/team/field-users", token, { displayName: "Léa" })).json() as { code: string };
  const field = (await t.server.inject({ method: "POST", url: "/auth/pair", payload: { code: r.code } })).json().token as string;
  return { token, orgId, userId, field };
}

async function missionToday(s: { orgId: string; userId: string }, email: string | null, title = "Payet"): Promise<string> {
  const [c] = await owner.db.execute<{ id: string }>(sql`insert into clients (organization_id, name, email, created_by) values (${s.orgId}, 'Mme Payet', ${email}, ${s.userId}) returning id`);
  const [m] = await owner.db.execute<{ id: string }>(sql`insert into missions (organization_id, title, client_id, scheduled_on, status, steps, created_by)
    values (${s.orgId}, ${title}, ${c!.id}, '2026-12-16', 'A_FAIRE', '[]'::jsonb, ${s.userId}) returning id`);
  return m!.id;
}
const days = async (orgId: string) =>
  [...(await owner.db.execute<{ kind: string; local_date: string }>(sql`select kind, local_date::text from heartbeat_days where organization_id = ${orgId} order by kind, local_date`))].map((r) => `${r.kind}:${r.local_date}`);

describe("avis de conservation (T4.3 1b, ADR-048)", () => {
  it("GET /home et GET /conservation : avis ouverts avec libellés du moment ; salarié 403 ; autre entreprise : rien", async () => {
    const t = server(at("2026-12-16T07:00:00Z"));
    const s = await signup(t);
    const other = await signup(t);
    const [m] = await owner.db.execute<{ id: string }>(sql`insert into missions (organization_id, title, status, started_at, closed_at, created_by)
      values (${s.orgId}, 'Salle de bain Payet', 'COMMENCEE', '2023-12-01', null, ${s.userId}) returning id`);
    await owner.db.execute(sql`insert into field_reports (id, organization_id, mission_id, author_id, kind, mime, byte_size, sha256, captured_at, received_at)
      values (${crypto.randomUUID()}, ${s.orgId}, ${m!.id}, ${s.userId}, 'PHOTO', 'image/jpeg', 1000, ${Buffer.alloc(32, 1)}, '2023-12-01', '2023-12-01')`);
    await owner.db.execute(sql`update missions set status = 'TERMINEE', closed_at = '2023-12-20' where id = ${m!.id}`);
    const items = [{ kind: "PHOTOS", id: m!.id, count: 1, dueOn: "2026-12-20" }];
    const [n] = await owner.db.execute<{ id: string }>(sql`insert into conservation_notices (organization_id, created_on, purge_on, items)
      values (${s.orgId}, '2026-12-16', '2027-01-15', ${JSON.stringify(items)}::jsonb) returning id`);
    const expected = [{ id: n!.id, purgeOn: "2027-01-15", lines: [{ ...items[0], label: "Salle de bain Payet" }] }];
    expect((await req(t, "GET", "/home", s.token)).json().conservation).toEqual(expected);
    expect((await req(t, "GET", "/conservation", s.token)).json()).toEqual(expected);
    expect((await req(t, "GET", "/conservation", s.field)).statusCode).toBe(403);
    expect((await req(t, "GET", "/conservation", other.token)).json()).toEqual([]);
    expect((await req(t, "GET", "/home", other.token)).json().conservation).toEqual([]);
    // Mission rouverte : la ligne disparaît tout de suite de la carte (revue Fable, petit 6).
    await owner.db.execute(sql`update missions set status = 'COMMENCEE', closed_at = null where id = ${m!.id}`);
    expect((await req(t, "GET", "/conservation", s.token)).json()).toEqual([{ ...expected[0], lines: [] }]);
  });
});

describe("GET /home", () => {
  it("salarié → 403 sur les 3 routes", async () => {
    const t = server(at("2026-12-16T07:00:00Z"));
    const s = await signup(t);
    const m = await missionToday(s, "payet@exemple.fr");
    await owner.db.execute(sql`insert into mission_assignees (organization_id, mission_id, user_id, assigned_by)
      select ${s.orgId}, ${m}, id, ${s.userId} from users where organization_id = ${s.orgId} and role = 'FIELD'`);
    expect((await req(t, "GET", "/home", s.field)).statusCode).toBe(403);
    expect((await req(t, "POST", "/home/hide", s.field, { family: "TAUX", subjects: ["TAUX"] })).statusCode).toBe(403);
    expect((await req(t, "POST", `/missions/${m}/delay-notice`, s.field)).statusCode).toBe(403);
  });

  it("samedi : ni briefing ni radar, rien d'enregistré", async () => {
    const t = server(at("2026-12-19T15:31:00Z"));
    const s = await signup(t);
    const h = (await req(t, "GET", "/home", s.token)).json();
    expect(h).toMatchObject({ today: "2026-12-19", workingDay: false, briefing: false, radar: false, timeZone: "Europe/Paris", nextBoundary: "2026-12-21T06:30:00.000Z" });
    expect(await days(s.orgId)).toEqual([]);
  });

  it("07 h 31 : briefing enregistré une fois ; 16 h 31 : radar, le chantier du jour apparaît ; aucun appel à l'assistant", async () => {
    const t = server(at("2026-12-16T06:31:00Z"));
    const s = await signup(t);
    const m = await missionToday(s, "payet@exemple.fr");
    const h1 = (await req(t, "GET", "/home", s.token)).json();
    expect(h1).toMatchObject({ today: "2026-12-16", workingDay: true, briefing: true, radar: false, missionsToday: 1, serverNow: "2026-12-16T06:31:00.000Z", nextBoundary: "2026-12-16T15:30:00.000Z" });
    expect(h1.radarCandidates).toEqual([]);
    await req(t, "GET", "/home", s.token);
    expect(await days(s.orgId)).toEqual(["BRIEFING:2026-12-16"]);
    t.clock.now = at("2026-12-16T15:31:00Z");
    const h2 = (await req(t, "GET", "/home", s.token)).json();
    expect(h2.radar).toBe(true);
    expect(h2.radarCandidates).toEqual([expect.objectContaining({ family: "MISSION_DU_JOUR", subjects: [`mission:${m}`], action: { label: "Prévenir le client", to: { screen: "prevenir", missionId: m } } })]);
    expect(await days(s.orgId)).toEqual(["BRIEFING:2026-12-16", "RADAR:2026-12-16"]);
    expect(forbiddenLlm.calls).toBe(0);
  });

  it("deux ouvertures simultanées à 07 h 30 → une seule ligne", async () => {
    const t = server(at("2026-12-16T06:30:00Z"));
    const s = await signup(t);
    await Promise.all([1, 2, 3].map(() => req(t, "GET", "/home", s.token)));
    expect(await days(s.orgId)).toEqual(["BRIEFING:2026-12-16"]);
  });

  it("actions à valider, nouvelles demandes et agenda non lu remontés", async () => {
    const t = server(at("2026-12-16T09:00:00Z"));
    const s = await signup(t);
    const [r] = await owner.db.execute<{ id: string }>(sql`insert into client_requests (organization_id, source, wished_from, wished_to, reading_state) values (${s.orgId}, 'COLLE', '2026-12-16', '2026-12-30', 'LUE') returning id`);
    await owner.db.execute(sql`insert into calendar_sources (organization_id, kind, label, url_sealed, created_at) values (${s.orgId}, 'GOOGLE', 'Agenda perso', ${Buffer.alloc(40, 1)}, '2026-12-16T05:00:00Z')`);
    const h = (await req(t, "GET", "/home", s.token)).json();
    expect(h.newRequestIds).toEqual([r!.id]);
    expect(h.pendingActions).toEqual([]);
    expect(h.agendaStale).toEqual({ label: "Agenda perso", since: "2026-12-16T05:00:00.000Z" });
  });
});

describe("POST /home/hide", () => {
  it("masqué jusqu'au lendemain local ; TVA obligatoire jamais ; données contrôlées", async () => {
    const t = server(at("2026-12-16T15:31:00Z"));
    const s = await signup(t);
    const m = await missionToday(s, "payet@exemple.fr");
    expect((await req(t, "POST", "/home/hide", s.token, { family: "MISSION_DU_JOUR", subjects: [`mission:${m}`] })).statusCode).toBe(204);
    expect((await req(t, "GET", "/home", s.token)).json().hidden).toEqual([{ family: "MISSION_DU_JOUR", subject: `mission:${m}` }]);
    // 23 h 59 à Paris : toujours masqué ; minuit passé : plus masqué.
    t.clock.now = at("2026-12-16T22:59:00Z");
    expect((await req(t, "GET", "/home", s.token)).json().hidden).toHaveLength(1);
    t.clock.now = at("2026-12-16T23:00:00Z");
    expect((await req(t, "GET", "/home", s.token)).json().hidden).toEqual([]);
    const tva = await req(t, "POST", "/home/hide", s.token, { family: "TVA_MAJOREE", subjects: ["TVA_MAJOREE"] });
    expect(tva.statusCode).toBe(400);
    expect(tva.json()).toEqual({ error: "NON_MASQUABLE" });
    expect((await req(t, "POST", "/home/hide", s.token, { family: "TAUX", subjects: [] })).statusCode).toBe(400);
    expect((await req(t, "POST", "/home/hide", s.token, { family: "INCONNUE", subjects: ["x"] })).statusCode).toBe(400);
    expect((await req(t, "POST", "/home/hide", s.token, { family: "TAUX", subjects: Array.from({ length: 21 }, (_, i) => `s${i}`) })).statusCode).toBe(400);
  });
});

describe("POST /missions/:id/delay-notice ([Prévenir le client])", () => {
  async function runLast(t: T) {
    t.clock.now = new Date(t.clock.now.getTime() + 5_000);
    const job = [...t.scheduler.jobs.values()].at(-1)!.job;
    return processActionJob({ db: app.db, email: t.email, now: () => t.clock.now }, job);
  }

  it("sans email ou email refusé par le schéma → 400 EMAIL_MANQUANT ; autre entreprise → 404", async () => {
    const t = server(at("2026-12-16T15:31:00Z"));
    const s = await signup(t);
    const other = await signup(t);
    const none = await missionToday(s, null);
    const bad = await missionToday(s, "a@b");
    expect((await req(t, "POST", `/missions/${none}/delay-notice`, s.token)).json()).toEqual({ error: "EMAIL_MANQUANT" });
    const b = await req(t, "POST", `/missions/${bad}/delay-notice`, s.token);
    expect([b.statusCode, b.json()]).toEqual([400, { error: "EMAIL_MANQUANT" }]);
    expect((await req(t, "POST", `/missions/${none}/delay-notice`, other.token)).statusCode).toBe(404);
    expect((await req(t, "POST", `/missions/pas-un-id/delay-notice`, s.token)).statusCode).toBe(404);
  });

  it("texte fixe à valider ; deux clics (même simultanés) → une seule action ; validé puis parti → toujours la même, statut rendu", async () => {
    const t = server(at("2026-12-16T15:31:00Z"));
    const s = await signup(t);
    const m = await missionToday(s, "payet@exemple.fr");
    const [a, b] = await Promise.all([req(t, "POST", `/missions/${m}/delay-notice`, s.token), req(t, "POST", `/missions/${m}/delay-notice`, s.token)]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 201]);
    const first = a.json();
    expect(b.json().actionId).toBe(first.actionId);
    expect(first.status).toBe("PENDING_APPROVAL");
    const row = (await owner.db.select().from(pendingActions).where(eq(pendingActions.id, first.actionId)))[0]!;
    expect(row).toMatchObject({ kind: "EMAIL", status: "PENDING_APPROVAL", source: `r5:${m}` });
    expect(row.payload).toEqual({
      to: "payet@exemple.fr",
      toName: "Mme Payet",
      subject: "Votre chantier du mercredi 16 décembre",
      text: "Bonjour Mme Payet,\n\nNous n'avons pas pu terminer votre chantier du mercredi 16 décembre comme prévu. Nous revenons vers vous très vite pour convenir de la suite.\n\nBien cordialement,\nPaul — Carrelage du Sud",
    });
    expect((await req(t, "POST", `/actions/${first.actionId}/approve`, s.token, { payloadSha256: first.payloadSha256 })).statusCode).toBe(200);
    expect((await req(t, "POST", `/missions/${m}/delay-notice`, s.token)).json()).toEqual({ ...first, status: "APPROVED" });
    const before = t.email.sentEmails.length;
    await runLast(t);
    expect(t.email.sentEmails.slice(before).filter((x) => x.to === "payet@exemple.fr")).toHaveLength(1);
    const again = await req(t, "POST", `/missions/${m}/delay-notice`, s.token);
    expect([again.statusCode, again.json()]).toEqual([200, { ...first, status: "DONE" }]);
    // Le lendemain, chantier reporté à ce jour : un nouveau message est possible.
    t.clock.now = at("2026-12-17T15:31:00Z");
    await owner.db.execute(sql`update missions set scheduled_on = '2026-12-17' where id = ${m}`);
    expect((await req(t, "POST", `/missions/${m}/delay-notice`, s.token)).statusCode).toBe(201);
  });

  it("chantier marqué terminé → le message encore à valider est retiré ; mission close → 409", async () => {
    const t = server(at("2026-12-16T15:31:00Z"));
    const s = await signup(t);
    const m = await missionToday(s, "payet@exemple.fr");
    const a = (await req(t, "POST", `/missions/${m}/delay-notice`, s.token)).json();
    expect((await req(t, "POST", `/missions/${m}/status`, s.token, { to: "TERMINEE" })).statusCode).toBe(200);
    expect((await owner.db.select().from(pendingActions).where(eq(pendingActions.id, a.actionId)))[0]!.status).toBe("REJECTED");
    expect((await req(t, "POST", `/missions/${m}/delay-notice`, s.token)).json()).toEqual({ error: "MISSION_CLOSE" });
  });

  it("pas le dernier jour du chantier → 409 PAS_AUJOURD_HUI (revue Fable n° 6)", async () => {
    const t = server(at("2026-12-16T15:31:00Z"));
    const s = await signup(t);
    const m = await missionToday(s, "payet@exemple.fr");
    await owner.db.execute(sql`update missions set ends_on = '2026-12-18' where id = ${m}`);
    const r = await req(t, "POST", `/missions/${m}/delay-notice`, s.token);
    expect([r.statusCode, r.json()]).toEqual([409, { error: "PAS_AUJOURD_HUI" }]);
  });

  it("chantier replanifié → le message encore à valider est retiré (revue Fable n° 8)", async () => {
    const t = server(at("2026-12-16T15:31:00Z"));
    const s = await signup(t);
    const m = await missionToday(s, "payet@exemple.fr");
    const a = (await req(t, "POST", `/missions/${m}/delay-notice`, s.token)).json();
    // Même jour gardé (titre changé) : le message reste.
    expect((await req(t, "PUT", `/missions/${m}`, s.token, { title: "Payet bis", steps: [], scheduledOn: "2026-12-16" })).statusCode).toBe(200);
    expect((await owner.db.select().from(pendingActions).where(eq(pendingActions.id, a.actionId)))[0]!.status).toBe("PENDING_APPROVAL");
    expect((await req(t, "PUT", `/missions/${m}`, s.token, { title: "Payet bis", steps: [], scheduledOn: "2026-12-18" })).statusCode).toBe(200);
    expect((await owner.db.select().from(pendingActions).where(eq(pendingActions.id, a.actionId)))[0]!.status).toBe("REJECTED");
  });
});

const here = fileURLToPath(new URL(".", import.meta.url));

describe("zéro appel à l'assistant dans le code de l'accueil", () => {
  it("aucun import de l'assistant", () => {
    const files = [
      join(here, "home.ts"),
      ...readdirSync(join(here, "../../../../packages/shared/src/heartbeat")).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts")).map((f) => join(here, "../../../../packages/shared/src/heartbeat", f)),
      join(here, "../../../../packages/db/src/heartbeat.ts"),
    ];
    for (const f of files) expect({ f, llm: /providers\/llm|runAgent|\bLlm\b/.test(readFileSync(f, "utf8")) }).toEqual({ f, llm: false });
  });
});
