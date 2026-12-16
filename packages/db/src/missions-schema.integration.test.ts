import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withOrgContext, type OrgContext } from "./org-context.js";
import { appDb, ownerDb, seedOrg, type SeededOrg } from "./test-helpers.js";

/*
 * T3.1 (ADR-038) — verrous de la migration 0024 : missions, assignations, remontées terrain (ajout seulement) et
 * contenus, isolés par entreprise ; le salarié ne lit que ses missions et ses envois ; durcissement des 7 anciennes
 * tables (organizations, users, sessions, login_codes, pairing_codes, organization_tax_settings, company_memory).
 */
const owner = ownerDb();
const app = appDb();
let A: SeededOrg;
let B: SeededOrg;
let A2: string; // second salarié de A

type Role = "ADMIN" | "FIELD" | "SYSTEM";
const ctx = (o: SeededOrg, role: Role, userId?: string): OrgContext => ({ orgId: o.orgId, userId: userId ?? (role === "FIELD" ? o.fieldId : o.adminId), role });
const as = <T>(o: SeededOrg, role: Role, fn: Parameters<typeof withOrgContext<T>>[2], userId?: string) => withOrgContext<T>(app.db, ctx(o, role, userId), fn);
const rows = async (o: SeededOrg, role: Role, q: ReturnType<typeof sql>, userId?: string) => as(o, role, async (tx) => [...(await tx.execute<Record<string, unknown>>(q))], userId);
const count = async (o: SeededOrg, role: Role, table: string, userId?: string) =>
  (await rows(o, role, sql`select 1 from ${sql.identifier(table)}`, userId)).length;

const mission = async (o: SeededOrg, status = "A_FAIRE") => {
  const started = status === "A_FAIRE" ? null : new Date().toISOString();
  const closed = status === "TERMINEE" || status === "ANNULEE" ? new Date().toISOString() : null;
  const r = await rows(o, "ADMIN", sql`insert into missions (organization_id, title, place, steps, status, started_at, closed_at, created_by)
    values (${o.orgId}, 'Salle de bain Martin', '12 rue des Lilas', '["Dépose", "Pose"]'::jsonb, ${status}, ${started}::timestamptz, ${closed}::timestamptz, ${o.adminId}) returning id`);
  return r[0]!["id"] as string;
};
const assign = (o: SeededOrg, m: string, user: string, role: Role = "ADMIN") =>
  rows(o, role, sql`insert into mission_assignees (organization_id, mission_id, user_id, assigned_by) values (${o.orgId}, ${m}, ${user}, ${o.adminId}) returning mission_id`);
const report = (o: SeededOrg, m: string, author: string, role: Role, kind: "PHOTO" | "VOCAL" = "PHOTO", id = crypto.randomUUID()) =>
  rows(o, role, sql`insert into field_reports (id, organization_id, mission_id, author_id, kind, mime, byte_size, duration_ms, sha256, captured_at)
    values (${id}, ${o.orgId}, ${m}, ${author}, ${kind}, ${kind === "PHOTO" ? "image/jpeg" : "audio/webm"}, 1000, ${kind === "VOCAL" ? 3000 : null},
            ${Buffer.alloc(32, 1)}, now()) returning id`, author).then((r) => r[0]!["id"] as string);
// Sans RETURNING : le salarié dépose des octets mais n'a aucun droit de les relire.
const content = (o: SeededOrg, id: string, role: Role, userId?: string) =>
  as(o, role, (tx) => tx.execute(sql`insert into field_report_contents (report_id, organization_id, content) values (${id}, ${o.orgId}, ${Buffer.alloc(1000, 7)})`), userId);

beforeAll(async () => {
  A = await seedOrg(owner, "TerrainA");
  B = await seedOrg(owner, "TerrainB");
  const r = await owner.db.execute<{ id: string }>(sql`insert into users (organization_id, display_name, role) values (${A.orgId}, 'Karim', 'FIELD') returning id`);
  A2 = r[0]!.id;
});
afterAll(async () => {
  await owner.close();
  await app.close();
});

describe("missions (migration 0024)", () => {
  it("une entreprise ne lit ni n'écrit les missions, assignations et remontées de l'autre ; RLS forcée", async () => {
    const m = await mission(A);
    await assign(A, m, A.fieldId);
    const r = await report(A, m, A.adminId, "ADMIN");
    await content(A, r, "ADMIN");
    for (const t of ["missions", "mission_assignees", "field_reports", "field_report_contents"]) {
      expect(await count(B, "ADMIN", t)).toBe(0);
      expect(await count(A, "ADMIN", t)).toBeGreaterThan(0);
      const f = await owner.db.execute<{ forced: boolean }>(sql`select relforcerowsecurity as forced from pg_class where relname = ${t}`);
      expect(f[0]!.forced).toBe(true);
    }
    await expect(assign(B, m, B.fieldId)).rejects.toThrow();
    await expect(report(B, m, B.adminId, "ADMIN")).rejects.toThrow();
  });

  it("le salarié lit seulement ses missions assignées, ses assignations et ses propres envois", async () => {
    const mine = await mission(A);
    const other = await mission(A);
    await assign(A, mine, A.fieldId);
    await assign(A, mine, A2);
    await assign(A, other, A2);
    const ids = (await rows(A, "FIELD", sql`select id from missions`)).map((x) => x["id"]);
    expect(ids).toContain(mine);
    expect(ids).not.toContain(other);
    expect(new Set((await rows(A, "FIELD", sql`select user_id from mission_assignees`)).map((x) => x["user_id"]))).toEqual(new Set([A.fieldId]));
    const r1 = await report(A, mine, A.fieldId, "FIELD");
    const r2 = await report(A, mine, A2, "FIELD");
    const seen = (await rows(A, "FIELD", sql`select id from field_reports`)).map((x) => x["id"]);
    expect(seen).toContain(r1);
    expect(seen).not.toContain(r2);
    // Contenus : le salarié dépose, mais ne relit rien (ajustement 1 de Nicolas).
    await content(A, r1, "FIELD");
    expect(await count(A, "FIELD", "field_report_contents")).toBe(0);
    // Il ne modifie ni ne crée de mission, ni ne s'assigne.
    await as(A, "FIELD", (tx) => tx.execute(sql`update missions set title = 'X' where id = ${mine}`)).catch(() => undefined);
    expect((await owner.db.execute<{ t: string }>(sql`select title as t from missions where id = ${mine}`))[0]!.t).toBe("Salle de bain Martin");
    await expect(rows(A, "FIELD", sql`insert into missions (organization_id, title, status, created_by) values (${A.orgId}, 'X', 'A_FAIRE', ${A.fieldId})`)).rejects.toThrow();
    await expect(assign(A, other, A.fieldId, "FIELD")).rejects.toThrow();
  });

  it("le salarié ne peut envoyer ni au nom d'un autre, ni sur une mission non assignée, fermée ou d'où il est retiré", async () => {
    const m = await mission(A);
    await assign(A, m, A.fieldId);
    // Au nom d'un collègue (author_id forgé) : refusé en base.
    await expect(
      as(A, "FIELD", (tx) => tx.execute(sql`insert into field_reports (id, organization_id, mission_id, author_id, kind, mime, byte_size, sha256, captured_at)
        values (${crypto.randomUUID()}, ${A.orgId}, ${m}, ${A2}, 'PHOTO', 'image/jpeg', 10, ${Buffer.alloc(32)}, now())`)),
    ).rejects.toThrow();
    const notMine = await mission(A);
    await expect(report(A, notMine, A.fieldId, "FIELD")).rejects.toThrow();
    const closed = await mission(A, "TERMINEE");
    await assign(A, closed, A.fieldId);
    await expect(report(A, closed, A.fieldId, "FIELD")).rejects.toThrow();
    // Ajustement 4 : mission ouverte exigée de tous, assignation exigée seulement du salarié.
    await expect(report(A, closed, A.adminId, "ADMIN")).rejects.toThrow();
    expect(await report(A, notMine, A.adminId, "ADMIN")).toBeTruthy();
    await as(A, "ADMIN", (tx) => tx.execute(sql`delete from mission_assignees where mission_id = ${m} and user_id = ${A.fieldId}`));
    await expect(report(A, m, A.fieldId, "FIELD")).rejects.toThrow();
  });

  it("on n'assigne qu'un salarié actif de l'entreprise", async () => {
    const m = await mission(A);
    await expect(assign(A, m, A.adminId)).rejects.toThrow();
    const off = await owner.db.execute<{ id: string }>(sql`insert into users (organization_id, display_name, role, status, disabled_at) values (${A.orgId}, 'Parti', 'FIELD', 'DISABLED', now()) returning id`);
    await expect(assign(A, m, off[0]!.id)).rejects.toThrow();
    await expect(assign(A, m, B.fieldId)).rejects.toThrow();
  });

  it("contraintes : statut et dates, étapes, vocal avec durée, photo en JPEG", async () => {
    await expect(rows(A, "ADMIN", sql`insert into missions (organization_id, title, status, created_by) values (${A.orgId}, 'X', 'TERMINEE', ${A.adminId})`)).rejects.toThrow();
    await expect(rows(A, "ADMIN", sql`insert into missions (organization_id, title, status, started_at, created_by) values (${A.orgId}, 'X', 'COMMENCEE', null, ${A.adminId})`)).rejects.toThrow();
    const tooMany = JSON.stringify(Array.from({ length: 13 }, (_, i) => `Étape ${i}`));
    await expect(rows(A, "ADMIN", sql`insert into missions (organization_id, title, steps, status, created_by) values (${A.orgId}, 'X', ${tooMany}::jsonb, 'A_FAIRE', ${A.adminId})`)).rejects.toThrow();
    await expect(rows(A, "ADMIN", sql`insert into missions (organization_id, title, steps, status, created_by) values (${A.orgId}, 'X', '[""]'::jsonb, 'A_FAIRE', ${A.adminId})`)).rejects.toThrow();
    const m = await mission(A);
    await expect(
      rows(A, "ADMIN", sql`insert into field_reports (id, organization_id, mission_id, author_id, kind, mime, byte_size, sha256, captured_at)
        values (${crypto.randomUUID()}, ${A.orgId}, ${m}, ${A.adminId}, 'VOCAL', 'audio/webm', 10, ${Buffer.alloc(32)}, now())`),
    ).rejects.toThrow();
    await expect(
      rows(A, "ADMIN", sql`insert into field_reports (id, organization_id, mission_id, author_id, kind, mime, byte_size, sha256, captured_at)
        values (${crypto.randomUUID()}, ${A.orgId}, ${m}, ${A.adminId}, 'PHOTO', 'image/png', 10, ${Buffer.alloc(32)}, now())`),
    ).rejects.toThrow();
    await expect(
      rows(A, "ADMIN", sql`insert into field_reports (id, organization_id, mission_id, author_id, kind, mime, byte_size, sha256, captured_at)
        values (${crypto.randomUUID()}, ${A.orgId}, ${m}, ${A.adminId}, 'PHOTO', 'image/jpeg', 2000000, ${Buffer.alloc(32)}, now())`),
    ).rejects.toThrow();
  });

  it("une remontée ne se modifie ni ne se supprime ; seule la purge (SYSTEM) efface les octets et pose purged_at une fois", async () => {
    const m = await mission(A);
    const r = await report(A, m, A.adminId, "ADMIN");
    await content(A, r, "ADMIN");
    await expect(as(A, "ADMIN", (tx) => tx.execute(sql`update field_reports set byte_size = 1 where id = ${r}`))).rejects.toThrow();
    await expect(as(A, "ADMIN", (tx) => tx.execute(sql`delete from field_reports where id = ${r}`))).rejects.toThrow();
    // Le dirigeant ne purge pas, ni n'efface d'octets.
    await as(A, "ADMIN", (tx) => tx.execute(sql`update field_reports set purged_at = now() where id = ${r}`)).catch(() => undefined);
    await as(A, "ADMIN", (tx) => tx.execute(sql`delete from field_report_contents where report_id = ${r}`)).catch(() => undefined);
    expect((await owner.db.execute<{ p: Date | null }>(sql`select purged_at as p from field_reports where id = ${r}`))[0]!.p).toBeNull();
    expect((await owner.db.execute(sql`select 1 from field_report_contents where report_id = ${r}`)).length).toBe(1);
    // La tâche de fond purge.
    await as(A, "SYSTEM", async (tx) => {
      await tx.execute(sql`delete from field_report_contents where report_id = ${r}`);
      await tx.execute(sql`update field_reports set purged_at = now() where id = ${r}`);
    });
    expect((await owner.db.execute(sql`select 1 from field_report_contents where report_id = ${r}`)).length).toBe(0);
    // purged_at ne revient jamais à vide ; aucune autre colonne ne change.
    await expect(as(A, "SYSTEM", (tx) => tx.execute(sql`update field_reports set purged_at = null where id = ${r}`))).rejects.toThrow();
    await expect(as(A, "SYSTEM", (tx) => tx.execute(sql`update field_reports set purged_at = now() where id = ${r}`))).rejects.toThrow();
  });
});

describe("durcissement des 7 anciennes tables pour le salarié (0024, § 5.1 bis)", () => {
  it("sous FIELD : rien sur organizations, Mémoire, réglages fiscaux, codes ; seulement sa fiche et ses sessions", async () => {
    await owner.db.execute(sql`insert into sessions (organization_id, user_id, token_hash, expires_at) values (${A.orgId}, ${A.fieldId}, ${crypto.getRandomValues(Buffer.alloc(32))}, now() + interval '1 day')`);
    await owner.db.execute(sql`insert into sessions (organization_id, user_id, token_hash, expires_at) values (${A.orgId}, ${A.adminId}, ${crypto.getRandomValues(Buffer.alloc(32))}, now() + interval '1 day')`);
    for (const t of ["organizations", "company_memory", "organization_tax_settings", "pairing_codes", "login_codes"]) {
      expect({ t, n: await count(A, "FIELD", t) }).toEqual({ t, n: 0 });
    }
    expect((await rows(A, "FIELD", sql`select id from users`)).map((x) => x["id"])).toEqual([A.fieldId]);
    expect(new Set((await rows(A, "FIELD", sql`select user_id from sessions`)).map((x) => x["user_id"]))).toEqual(new Set([A.fieldId]));
    // Ni promotion, ni écriture sur l'entreprise, ni ouverture de session.
    await as(A, "FIELD", (tx) => tx.execute(sql`update users set role = 'ADMIN' where id = ${A.fieldId}`)).catch(() => undefined);
    expect((await owner.db.execute<{ r: string }>(sql`select role as r from users where id = ${A.fieldId}`))[0]!.r).toBe("FIELD");
    await expect(
      rows(A, "FIELD", sql`insert into sessions (organization_id, user_id, token_hash, expires_at) values (${A.orgId}, ${A.fieldId}, ${Buffer.alloc(32, 7)}, now() + interval '1 day')`),
    ).rejects.toThrow();
    await as(A, "FIELD", (tx) => tx.execute(sql`update organizations set name = 'Piraté' where id = ${A.orgId}`)).catch(() => undefined);
    expect((await owner.db.execute<{ n: string }>(sql`select name as n from organizations where id = ${A.orgId}`))[0]!.n).not.toBe("Piraté");
  });

  it("le salarié révoque sa session mais ne la prolonge pas", async () => {
    const s = await owner.db.execute<{ id: string }>(
      sql`insert into sessions (organization_id, user_id, token_hash, expires_at) values (${A.orgId}, ${A.fieldId}, ${crypto.getRandomValues(Buffer.alloc(32))}, now() + interval '1 day') returning id`,
    );
    const id = s[0]!.id;
    await expect(as(A, "FIELD", (tx) => tx.execute(sql`update sessions set expires_at = now() + interval '900 days' where id = ${id}`))).rejects.toThrow();
    await as(A, "FIELD", (tx) => tx.execute(sql`update sessions set revoked_at = now() where id = ${id}`));
    expect((await owner.db.execute<{ r: Date | null }>(sql`select revoked_at as r from sessions where id = ${id}`))[0]!.r).not.toBeNull();
    await expect(as(A, "FIELD", (tx) => tx.execute(sql`update sessions set revoked_at = null where id = ${id}`))).rejects.toThrow();
  });

  it("sans rôle déclaré, plus rien sur ces tables ; ADMIN et SYSTEM gardent leurs droits", async () => {
    const none = (q: ReturnType<typeof sql>) => withOrgContext(app.db, { orgId: A.orgId, role: "" as never }, async (tx) => (await tx.execute(q)).length);
    expect(await none(sql`select 1 from organizations`)).toBe(0);
    expect(await none(sql`select 1 from users`)).toBe(0);
    for (const role of ["ADMIN", "SYSTEM"] as const) {
      expect(await count(A, role, "organizations")).toBe(1);
      expect(await count(A, role, "users")).toBeGreaterThanOrEqual(3);
    }
    await as(A, "ADMIN", (tx) => tx.execute(sql`update organizations set name = 'Entreprise TerrainA' where id = ${A.orgId}`));
    expect(await rows(A, "SYSTEM", sql`insert into sessions (organization_id, user_id, token_hash, expires_at) values (${A.orgId}, ${A.fieldId}, ${crypto.getRandomValues(Buffer.alloc(32))}, now() + interval '1 day') returning id`)).toHaveLength(1);
  });

  it("org_profile() donne au salarié le nom et le métier, et rien à un autre rôle", async () => {
    await owner.db.execute(sql`update organizations set trade_pack = 'CHANTIER' where id = ${A.orgId}`);
    const p = await rows(A, "FIELD", sql`select * from field_private.org_profile()`);
    expect(p).toEqual([{ name: "Entreprise TerrainA", trade_pack: "CHANTIER", territory: null }]);
    expect(await rows(A, "ADMIN", sql`select * from field_private.org_profile()`)).toEqual([]);
    expect(await withOrgContext(app.db, { orgId: A.orgId, role: "" as never }, async (tx) => (await tx.execute(sql`select * from field_private.org_profile()`)).length)).toBe(0);
    const pub = await owner.db.execute<{ ok: boolean }>(sql`select has_function_privilege('public', 'field_private.org_profile()', 'EXECUTE') as ok`);
    expect(pub[0]!.ok).toBe(false);
  });

  it("org_profile() donne au salarié le territoire de la DERNIÈRE confirmation de SON entreprise, rien d'autre (T4.3 1c, ADR-049)", async () => {
    const settle = (o: SeededOrg, territory: string, at: string) =>
      owner.db.execute(sql`insert into organization_tax_settings (organization_id, territory, is_micro, charges_vat, confirmed_rates, confirmed_by, confirmed_at)
        values (${o.orgId}, ${territory}::territory, false, 'YES', '[]'::jsonb, ${o.adminId}, ${at}::timestamptz)`);
    await settle(A, "REUNION", "2026-12-01T08:00:00Z");
    await settle(A, "FR_METRO", "2026-11-01T08:00:00Z"); // plus ancienne, insérée après : ignorée
    await settle(B, "GUYANE", "2026-12-10T08:00:00Z");
    expect(await rows(A, "FIELD", sql`select territory from field_private.org_profile()`)).toEqual([{ territory: "REUNION" }]);
    expect(await rows(B, "FIELD", sql`select territory from field_private.org_profile()`)).toEqual([{ territory: "GUYANE" }]);
    // Le salarié lui-même ne lit toujours pas la table des réglages (ni taux, ni réponses).
    expect(await count(A, "FIELD", "organization_tax_settings")).toBe(0);
  });
});
