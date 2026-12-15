import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withOrgContext, type OrgContext } from "./org-context.js";
import { appDb, ownerDb, seedOrg, type SeededOrg } from "./test-helpers.js";

/*
 * T4.1 étape 1 (ADR-044) — verrous de la migration 0029 : règles du planning, agendas lus, occupations copiées et flux
 * publié, dirigeant et tâches de fond seulement, isolés par entreprise ; 3 agendas au plus ; heure et durée des
 * missions cohérentes ; fonctions SECURITY DEFINER minimales.
 */
const owner = ownerDb();
const app = appDb();
let A: SeededOrg;
let B: SeededOrg;

type Role = "ADMIN" | "FIELD" | "SYSTEM";
const ctx = (o: SeededOrg, role: Role): OrgContext => ({ orgId: o.orgId, userId: role === "FIELD" ? o.fieldId : o.adminId, role });
const rows = (o: SeededOrg, role: Role, q: ReturnType<typeof sql>) => withOrgContext(app.db, ctx(o, role), async (tx) => [...(await tx.execute<Record<string, unknown>>(q))]);
const hash = (t: string) => createHash("sha256").update(t).digest("hex");
const sealed = Buffer.alloc(64, 7);

async function addSource(o: SeededOrg, label = "Agenda Google"): Promise<string> {
  const [s] = await rows(o, "ADMIN", sql`insert into calendar_sources (organization_id, kind, label, url_sealed) values (${o.orgId}, 'GOOGLE', ${label}, ${sealed}) returning id`);
  return s!["id"] as string;
}

beforeAll(async () => {
  A = await seedOrg(owner, "PlanA");
  B = await seedOrg(owner, "PlanB");
});
afterAll(async () => {
  await owner.close();
  await app.close();
});

const TABLES = ["planning_settings", "calendar_sources", "calendar_busy", "agenda_feeds"];

describe("planning (migration 0029)", () => {
  it("une entreprise ne lit ni n'écrit le planning de l'autre ; le salarié ne voit rien et n'écrit rien", async () => {
    await rows(A, "ADMIN", sql`insert into planning_settings (organization_id) values (${A.orgId})`);
    const src = await addSource(A);
    await rows(A, "SYSTEM", sql`insert into calendar_busy (organization_id, source_id, starts_at, ends_at) values (${A.orgId}, ${src}, '2026-12-17T08:00Z', '2026-12-17T09:00Z')`);
    await rows(A, "ADMIN", sql`insert into agenda_feeds (organization_id, token_sha256) values (${A.orgId}, ${hash("a-" + A.orgId)})`);
    for (const t of TABLES) {
      expect({ t, n: (await rows(A, "ADMIN", sql`select 1 from ${sql.identifier(t)}`)).length > 0 }).toEqual({ t, n: true });
      expect({ t, n: (await rows(A, "SYSTEM", sql`select 1 from ${sql.identifier(t)}`)).length > 0 }).toEqual({ t, n: true });
      expect({ t, n: (await rows(B, "ADMIN", sql`select 1 from ${sql.identifier(t)}`)).length }).toEqual({ t, n: 0 });
      expect({ t, n: (await rows(A, "FIELD", sql`select 1 from ${sql.identifier(t)}`)).length }).toEqual({ t, n: 0 });
    }
    // Écritures croisées ou du salarié : refusées.
    await expect(rows(B, "ADMIN", sql`insert into calendar_sources (organization_id, kind, label, url_sealed) values (${A.orgId}, 'GOOGLE', 'x', ${sealed})`)).rejects.toThrow();
    await expect(rows(B, "ADMIN", sql`insert into calendar_busy (organization_id, source_id, starts_at, ends_at) values (${B.orgId}, ${src}, now(), now() + interval '1 hour')`)).rejects.toThrow();
    await expect(rows(A, "FIELD", sql`insert into planning_settings (organization_id) values (${A.orgId})`)).rejects.toThrow();
    await expect(rows(A, "FIELD", sql`insert into calendar_sources (organization_id, kind, label, url_sealed) values (${A.orgId}, 'GOOGLE', 'x', ${sealed})`)).rejects.toThrow();
    expect(await rows(B, "ADMIN", sql`update planning_settings set buffer_minutes = 0 where organization_id = ${A.orgId} returning 1`)).toHaveLength(0);
    expect(await rows(B, "ADMIN", sql`delete from calendar_sources where id = ${src} returning 1`)).toHaveLength(0);
    expect(await rows(A, "FIELD", sql`update agenda_feeds set show_titles = true returning 1`)).toHaveLength(0);
  });

  it("règles : valeurs permises seulement", async () => {
    const o = await seedOrg(owner, "PlanRules");
    const ins = (cols: ReturnType<typeof sql>) => rows(o, "ADMIN", sql`insert into planning_settings ${cols}`);
    await expect(ins(sql`(organization_id, buffer_minutes) values (${o.orgId}, 20)`)).rejects.toThrow();
    await expect(ins(sql`(organization_id, notice_days) values (${o.orgId}, 15)`)).rejects.toThrow();
    await expect(ins(sql`(organization_id, parallel_jobs) values (${o.orgId}, 6)`)).rejects.toThrow();
    await expect(ins(sql`(organization_id, default_duration_minutes) values (${o.orgId}, 10)`)).rejects.toThrow();
    await expect(ins(sql`(organization_id, break_start) values (${o.orgId}, '12:00')`)).rejects.toThrow();
    await expect(ins(sql`(organization_id, break_start, break_end) values (${o.orgId}, '13:30', '12:00')`)).rejects.toThrow();
    await expect(ins(sql`(organization_id, break_start, break_end) values (${o.orgId}, '24:00', '25:00')`)).rejects.toThrow();
    await ins(sql`(organization_id, break_start, break_end) values (${o.orgId}, '12:00', '13:30')`);
    const [r] = await rows(o, "ADMIN", sql`select buffer_minutes, notice_days, parallel_jobs, default_duration_minutes from planning_settings`);
    expect(r).toEqual({ buffer_minutes: 30, notice_days: 1, parallel_jobs: 1, default_duration_minutes: 60 });
    await expect(rows(o, "ADMIN", sql`delete from planning_settings`)).rejects.toThrow();
  });

  it("3 agendas au plus ; l'adresse d'un agenda ne change pas ; retirer efface sa copie", async () => {
    const o = await seedOrg(owner, "PlanCap");
    const s1 = await addSource(o, "Un");
    await addSource(o, "Deux");
    await addSource(o, "Trois");
    await expect(addSource(o, "Quatre")).rejects.toThrow();
    await expect(rows(o, "ADMIN", sql`update calendar_sources set url_sealed = ${Buffer.alloc(64, 8)} where id = ${s1}`)).rejects.toThrow();
    await expect(rows(o, "ADMIN", sql`insert into calendar_sources (organization_id, kind, label, url_sealed) values (${o.orgId}, 'AUTRE', 'x', ${sealed})`)).rejects.toThrow();
    await rows(o, "SYSTEM", sql`insert into calendar_busy (organization_id, source_id, starts_at, ends_at) values (${o.orgId}, ${s1}, '2026-12-17T08:00Z', '2026-12-17T09:00Z')`);
    await expect(rows(o, "SYSTEM", sql`insert into calendar_busy (organization_id, source_id, starts_at, ends_at) values (${o.orgId}, ${s1}, '2026-12-17T09:00Z', '2026-12-17T08:00Z')`)).rejects.toThrow();
    await rows(o, "ADMIN", sql`delete from calendar_sources where id = ${s1}`);
    expect(await rows(o, "ADMIN", sql`select 1 from calendar_busy`)).toHaveLength(0);
    await addSource(o, "Quatre");
  });

  it("flux publié : empreinte unique, jamais supprimé", async () => {
    const o = await seedOrg(owner, "PlanFeed");
    await rows(o, "ADMIN", sql`insert into agenda_feeds (organization_id, token_sha256) values (${o.orgId}, ${hash("feed-" + o.orgId)})`);
    await expect(rows(o, "ADMIN", sql`delete from agenda_feeds`)).rejects.toThrow();
    await expect(rows(o, "ADMIN", sql`update agenda_feeds set token_sha256 = 'abc'`)).rejects.toThrow();
    await expect(rows(o, "ADMIN", sql`update agenda_feeds set key_version = 0`)).rejects.toThrow();
  });

  it("heure et durée des missions : cohérentes ; le salarié lit l'heure de sa mission assignée", async () => {
    const [m] = await rows(A, "ADMIN", sql`insert into missions (organization_id, title, scheduled_on, starts_at, duration_minutes, created_by)
      values (${A.orgId}, 'Pose', '2026-12-17', '2026-12-17T04:30Z', 90, ${A.adminId}) returning id`);
    const bad = (cols: ReturnType<typeof sql>) => rows(A, "ADMIN", sql`insert into missions (organization_id, title, created_by, ${cols}`);
    await expect(bad(sql`starts_at) values (${A.orgId}, 'x', ${A.adminId}, now())`)).rejects.toThrow();
    await expect(bad(sql`scheduled_on, duration_minutes) values (${A.orgId}, 'x', ${A.adminId}, '2026-12-17', 60)`)).rejects.toThrow();
    await expect(bad(sql`scheduled_on, starts_at, duration_minutes) values (${A.orgId}, 'x', ${A.adminId}, '2026-12-17', now(), 10)`)).rejects.toThrow();
    await expect(bad(sql`scheduled_on, ends_on) values (${A.orgId}, 'x', ${A.adminId}, '2026-12-17', '2026-12-16')`)).rejects.toThrow();
    await expect(bad(sql`scheduled_on, ends_on) values (${A.orgId}, 'x', ${A.adminId}, '2026-12-17', '2027-02-16')`)).rejects.toThrow();
    await expect(bad(sql`scheduled_on, starts_at, ends_on) values (${A.orgId}, 'x', ${A.adminId}, '2026-12-17', now(), '2026-12-18')`)).rejects.toThrow();
    await expect(bad(sql`ends_on) values (${A.orgId}, 'x', ${A.adminId}, '2026-12-18')`)).rejects.toThrow();
    await bad(sql`scheduled_on, ends_on) values (${A.orgId}, 'Chantier long', ${A.adminId}, '2026-12-17', '2027-02-15')`);
    await owner.db.execute(sql`insert into mission_assignees (organization_id, mission_id, user_id, assigned_by) values (${A.orgId}, ${m!["id"]}, ${A.fieldId}, ${A.adminId})`);
    const [seen] = await rows(A, "FIELD", sql`select starts_at, duration_minutes, ends_on from missions where id = ${m!["id"]}`);
    expect(seen).toEqual({ starts_at: expect.anything(), duration_minutes: 90, ends_on: null });
    expect(new Date(seen!["starts_at"] as string).toISOString()).toBe("2026-12-17T04:30:00.000Z");
    // Le salarié ne change ni l'heure ni la durée.
    expect(await rows(A, "FIELD", sql`update missions set duration_minutes = 120 where id = ${m!["id"]} returning 1`)).toHaveLength(0);
  });

  it("fonctions : résolution du flux par empreinte, liste des entreprises réservée à SYSTEM", async () => {
    const o = await seedOrg(owner, "PlanFn");
    const h = hash("fn-" + o.orgId);
    await rows(o, "ADMIN", sql`insert into agenda_feeds (organization_id, token_sha256, show_titles) values (${o.orgId}, ${h}, true)`);
    // Sans entreprise déclarée (route publique) : seule la fonction trouve le flux.
    const found = await app.db.execute<{ organization_id: string; show_titles: boolean }>(sql`select * from calendar_private.resolve_feed(${h})`);
    expect([...found]).toEqual([{ organization_id: o.orgId, show_titles: true }]);
    expect([...(await app.db.execute(sql`select * from calendar_private.resolve_feed(${hash("autre")})`))]).toHaveLength(0);
    await rows(o, "ADMIN", sql`update agenda_feeds set revoked_at = now()`);
    expect([...(await app.db.execute(sql`select * from calendar_private.resolve_feed(${h})`))]).toHaveLength(0);
    await expect(rows(o, "ADMIN", sql`select * from calendar_private.orgs_with_sources()`)).rejects.toThrow();
    await addSource(o);
    const orgs = await rows(o, "SYSTEM", sql`select * from calendar_private.orgs_with_sources() as org`);
    expect(orgs.map((r) => r["org"])).toContain(o.orgId);
  });
});
