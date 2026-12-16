import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withOrgContext, type OrgContext } from "./org-context.js";
import { insertClientRequest, listOrgsWithRequestReading, type NewClientRequest } from "./requests.js";
import { users } from "./schema/users.js";
import { appDb, ownerDb, seedOrg, type SeededOrg } from "./test-helpers.js";

/*
 * T4.2 (ADR-046) — verrous de la migration 0031 : jour du briefing / du radar (une ligne par entreprise, sorte et jour
 * local), sujets masqués par dirigeant, dirigeant et tâches de fond seulement ; rattrapage des lectures de demandes
 * limité aux entreprises qui ont une lecture due (accord de Nicolas du 16/12, modèle ADR-040).
 */
const owner = ownerDb();
const app = appDb();
let A: SeededOrg;
let B: SeededOrg;
let admin2: string;

type Role = "ADMIN" | "FIELD" | "SYSTEM";
const ctx = (o: SeededOrg, role: Role, userId?: string): OrgContext => ({ orgId: o.orgId, userId: userId ?? (role === "FIELD" ? o.fieldId : o.adminId), role });
const rows = (o: SeededOrg, role: Role, q: ReturnType<typeof sql>, userId?: string) =>
  withOrgContext(app.db, ctx(o, role, userId), async (tx) => [...(await tx.execute<Record<string, unknown>>(q))]);

const base: NewClientRequest = {
  source: "COLLE",
  receivedAt: new Date("2026-12-16T06:00:00Z"),
  contact: { name: "Mme Payet", email: null, phone: "+262692000000", address: null },
  wanted: "Bonjour, il faudrait refaire la salle de bain.",
  form: null,
  wishedKind: "ASAP",
  wishedDate: null,
  wishedFrom: "2026-12-16",
  wishedTo: "2026-12-30",
  readingState: "A_LIRE",
};

beforeAll(async () => {
  A = await seedOrg(owner, "HbA");
  B = await seedOrg(owner, "HbB");
  const [u] = await owner.db.insert(users).values({ organizationId: A.orgId, email: `associe-${A.orgId.slice(0, 8)}@exemple.fr`, displayName: "Associé", role: "ADMIN" }).returning();
  admin2 = u!.id;
});
afterAll(async () => {
  await owner.close();
  await app.close();
});

const hide = (o: SeededOrg, userId: string, subject: string, until = "2026-12-17") =>
  rows(o, "ADMIN", sql`insert into home_hidden_subjects (organization_id, user_id, family, subject, until_date) values (${o.orgId}, ${userId}, 'DEMANDES', ${subject}, ${until})`, userId);

describe("briefing et masquages (migration 0031)", () => {
  it("isolation : l'entreprise B ne lit ni n'écrit les lignes de A (2 tables)", async () => {
    await rows(A, "ADMIN", sql`insert into heartbeat_days (organization_id, kind, local_date) values (${A.orgId}, 'BRIEFING', '2026-12-01')`);
    await hide(A, A.adminId, "request:iso");
    for (const t of ["heartbeat_days", "home_hidden_subjects"]) {
      expect({ t, n: (await rows(A, "ADMIN", sql`select 1 from ${sql.identifier(t)}`)).length > 0 }).toEqual({ t, n: true });
      expect({ t, n: (await rows(B, "ADMIN", sql`select 1 from ${sql.identifier(t)}`)).length }).toEqual({ t, n: 0 });
    }
    await expect(rows(B, "ADMIN", sql`insert into heartbeat_days (organization_id, kind, local_date) values (${A.orgId}, 'BRIEFING', '2026-12-02')`)).rejects.toThrow();
    await expect(rows(B, "ADMIN", sql`insert into home_hidden_subjects (organization_id, user_id, family, subject, until_date) values (${A.orgId}, ${A.adminId}, 'DEMANDES', 'request:x', '2026-12-17')`, B.adminId)).rejects.toThrow();
    // Un dirigeant de B ne peut pas viser un utilisateur de A, même dans son entreprise (clé composée).
    await expect(rows(B, "ADMIN", sql`insert into home_hidden_subjects (organization_id, user_id, family, subject, until_date) values (${B.orgId}, ${A.adminId}, 'DEMANDES', 'request:y', '2026-12-17')`, A.adminId)).rejects.toThrow();
  });

  it("FIELD : 0 ligne en lecture, insertion refusée (2 tables)", async () => {
    for (const t of ["heartbeat_days", "home_hidden_subjects"]) {
      expect({ t, n: (await rows(A, "FIELD", sql`select 1 from ${sql.identifier(t)}`)).length }).toEqual({ t, n: 0 });
    }
    await expect(rows(A, "FIELD", sql`insert into heartbeat_days (organization_id, kind, local_date) values (${A.orgId}, 'RADAR', '2026-12-03')`)).rejects.toThrow();
    await expect(rows(A, "FIELD", sql`insert into home_hidden_subjects (organization_id, user_id, family, subject, until_date) values (${A.orgId}, ${A.fieldId}, 'DEMANDES', 'request:f', '2026-12-17')`)).rejects.toThrow();
  });

  it("le jour enregistré ne change plus : ni mise à jour ni effacement par l'API ; sorte contrôlée", async () => {
    await rows(A, "ADMIN", sql`insert into heartbeat_days (organization_id, kind, local_date) values (${A.orgId}, 'RADAR', '2026-12-04')`);
    await expect(rows(A, "ADMIN", sql`update heartbeat_days set local_date = '2026-12-05' where organization_id = ${A.orgId}`)).rejects.toThrow();
    await expect(rows(A, "SYSTEM", sql`delete from heartbeat_days where organization_id = ${A.orgId}`)).rejects.toThrow();
    await expect(rows(A, "ADMIN", sql`insert into heartbeat_days (organization_id, kind, local_date) values (${A.orgId}, 'AUTRE', '2026-12-04')`)).rejects.toThrow();
  });

  it("2 dirigeants : chacun ne lit, ne modifie et n'efface que ses masquages", async () => {
    await hide(A, A.adminId, "request:moi");
    await hide(A, admin2, "request:associe");
    const mine = await rows(A, "ADMIN", sql`select subject from home_hidden_subjects order by subject`);
    expect(mine.map((r) => r.subject)).not.toContain("request:associe");
    expect(mine.map((r) => r.subject)).toContain("request:moi");
    const theirs = await rows(A, "ADMIN", sql`select subject from home_hidden_subjects`, admin2);
    expect(theirs.map((r) => r.subject)).toEqual(["request:associe"]);
    expect(await rows(A, "ADMIN", sql`update home_hidden_subjects set until_date = '2027-01-01' where subject = 'request:associe' returning 1`)).toHaveLength(0);
    expect(await rows(A, "ADMIN", sql`delete from home_hidden_subjects where subject = 'request:associe' returning 1`)).toHaveLength(0);
    // Un dirigeant ne masque pas pour un autre.
    await expect(rows(A, "ADMIN", sql`insert into home_hidden_subjects (organization_id, user_id, family, subject, until_date) values (${A.orgId}, ${admin2}, 'DEMANDES', 'request:pour-lui', '2026-12-17')`)).rejects.toThrow();
    // Le dirigeant modifie sa ligne (date seulement) et efface les siennes.
    expect(await rows(A, "ADMIN", sql`update home_hidden_subjects set until_date = '2026-12-18' where subject = 'request:moi' returning 1`)).toHaveLength(1);
    await expect(rows(A, "ADMIN", sql`update home_hidden_subjects set subject = 'request:autre' where subject = 'request:moi'`)).rejects.toThrow();
    expect(await rows(A, "ADMIN", sql`delete from home_hidden_subjects where subject = 'request:moi' returning 1`)).toHaveLength(1);
  });

  it("home_hidden_subjects sous SYSTEM : aucune erreur de conversion, toutes les lignes de l'entreprise", async () => {
    await hide(A, A.adminId, "request:sys");
    const r = await withOrgContext(app.db, { orgId: A.orgId, role: "SYSTEM" }, async (tx) => [...(await tx.execute<{ n: number }>(sql`select count(*)::int as n from home_hidden_subjects`))]);
    expect(r[0]!.n).toBeGreaterThan(0);
  });

  it("taille des familles et sujets bornée", async () => {
    await expect(hide(A, A.adminId, "x".repeat(101))).rejects.toThrow();
    await expect(rows(A, "ADMIN", sql`insert into home_hidden_subjects (organization_id, user_id, family, subject, until_date) values (${A.orgId}, ${A.adminId}, ${"F".repeat(41)}, 'request:z', '2026-12-17')`)).rejects.toThrow();
  });

  it("deux insertions BRIEFING simultanées du même jour → 1 ligne", async () => {
    const ins = () => rows(A, "ADMIN", sql`insert into heartbeat_days (organization_id, kind, local_date) values (${A.orgId}, 'BRIEFING', '2026-12-16') on conflict do nothing returning 1`);
    const [x, y] = await Promise.all([ins(), ins()]);
    expect(x!.length + y!.length).toBe(1);
    const n = await rows(A, "ADMIN", sql`select 1 from heartbeat_days where kind = 'BRIEFING' and local_date = '2026-12-16'`);
    expect(n).toHaveLength(1);
  });

  it("deux jours locaux de part et d'autre de minuit (La Réunion, Martinique) → 2 lignes", async () => {
    for (const d of ["2026-12-20", "2026-12-21"]) {
      expect(await rows(B, "ADMIN", sql`insert into heartbeat_days (organization_id, kind, local_date) values (${B.orgId}, 'RADAR', ${d}) on conflict do nothing returning 1`)).toHaveLength(1);
    }
    expect(await rows(B, "ADMIN", sql`select 1 from heartbeat_days where kind = 'RADAR'`)).toHaveLength(2);
  });
});

describe("rattrapage des lectures de demandes filtré (orgs_with_request_reading)", () => {
  it("refusée hors SYSTEM ; rend A (lecture due), pas B (seulement lue), pas C (à relire plus tard)", async () => {
    const now = new Date("2026-12-16T08:00:00Z");
    const C = await seedOrg(owner, "HbC");
    const D = await seedOrg(owner, "HbD");
    const sys = (o: SeededOrg) => ({ orgId: o.orgId, role: "SYSTEM" as const });
    await withOrgContext(app.db, sys(A), (tx) => insertClientRequest(tx, base));
    await withOrgContext(app.db, sys(B), (tx) => insertClientRequest(tx, { ...base, readingState: "LUE" }));
    const c = await withOrgContext(app.db, sys(C), (tx) => insertClientRequest(tx, base));
    await owner.db.execute(sql`update client_requests set next_retry_at = ${new Date(now.getTime() + 3_600_000).toISOString()}::timestamptz where id = ${c.id}`);
    const d = await withOrgContext(app.db, sys(D), (tx) => insertClientRequest(tx, base));
    await owner.db.execute(sql`update client_requests set reading_state = 'EN_COURS', read_claimed_at = ${now.toISOString()}::timestamptz where id = ${d.id}`);

    await expect(rows(A, "ADMIN", sql`select * from request_private.orgs_with_request_reading(now())`)).rejects.toThrow();
    const orgs = await listOrgsWithRequestReading(app.db, now);
    expect(orgs).toContain(A.orgId);
    expect(orgs).toContain(D.orgId);
    expect(orgs).not.toContain(B.orgId);
    expect(orgs).not.toContain(C.orgId);
    // Plus tard, la lecture de C est due.
    expect(await listOrgsWithRequestReading(app.db, new Date(now.getTime() + 2 * 3_600_000))).toContain(C.orgId);
  });
});
