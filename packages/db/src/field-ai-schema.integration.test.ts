import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withOrgContext, type OrgContext } from "./org-context.js";
import { appDb, ownerDb, seedOrg, type SeededOrg } from "./test-helpers.js";

/*
 * T3.2 étape 2 (ADR-040) — verrous de la migration 0026 : transcriptions et propositions lues par le dirigeant,
 * écrites par les tâches de fond, invisibles du salarié ; le dirigeant ne change que la décision, une fois ;
 * la liste des entreprises n'est donnée qu'aux tâches de fond.
 */
const owner = ownerDb();
const app = appDb();
let A: SeededOrg;
let B: SeededOrg;

type Role = "ADMIN" | "FIELD" | "SYSTEM";
const ctx = (o: SeededOrg, role: Role): OrgContext => ({ orgId: o.orgId, userId: role === "FIELD" ? o.fieldId : o.adminId, role });
const rows = (o: SeededOrg, role: Role, q: ReturnType<typeof sql>) => withOrgContext(app.db, ctx(o, role), async (tx) => [...(await tx.execute<Record<string, unknown>>(q))]);

async function vocal(o: SeededOrg, kind: "PHOTO" | "VOCAL" = "VOCAL"): Promise<{ mission: string; report: string }> {
  const m = await rows(o, "ADMIN", sql`insert into missions (organization_id, title, created_by) values (${o.orgId}, 'Salle de bain', ${o.adminId}) returning id`);
  const mission = m[0]!["id"] as string;
  await rows(o, "ADMIN", sql`insert into mission_assignees (organization_id, mission_id, user_id, assigned_by) values (${o.orgId}, ${mission}, ${o.fieldId}, ${o.adminId}) returning mission_id`);
  const report = crypto.randomUUID();
  await rows(o, "FIELD", sql`insert into field_reports (id, organization_id, mission_id, author_id, kind, mime, byte_size, duration_ms, sha256, captured_at)
    values (${report}, ${o.orgId}, ${mission}, ${o.fieldId}, ${kind}, ${kind === "PHOTO" ? "image/jpeg" : "audio/webm"}, 1000, ${kind === "VOCAL" ? 3000 : null}, ${Buffer.alloc(32, 1)}, now()) returning id`);
  return { mission, report };
}
const transcript = (o: SeededOrg, report: string, role: Role = "SYSTEM") =>
  rows(o, role, sql`insert into field_report_transcripts (report_id, organization_id, status, text, transcribed_at, route_status)
    values (${report}, ${o.orgId}, 'FAITE', 'Le chantier est terminé.', now(), 'FAITE') returning report_id`);
const suggestion = (o: SeededOrg, v: { mission: string; report: string }, role: Role = "SYSTEM") =>
  rows(o, role, sql`insert into mission_suggestions (organization_id, mission_id, report_id, intent, summary, status_hint)
    values (${o.orgId}, ${v.mission}, ${v.report}, 'STATUT', 'Chantier terminé', 'TERMINEE') returning id`).then((r) => r[0]!["id"] as string);

/** Drizzle emballe l'erreur de PostgreSQL : on lit le message d'origine (ou la contrainte). */
async function failsWith(p: Promise<unknown>, re: RegExp): Promise<void> {
  const e = await p.then(
    () => null,
    (err: unknown) => err as { cause?: { message?: string; constraint_name?: string } },
  );
  expect(e, "aurait dû échouer").not.toBeNull();
  expect(`${e?.cause?.message ?? ""} ${e?.cause?.constraint_name ?? ""}`).toMatch(re);
}

beforeAll(async () => {
  A = await seedOrg(owner, "RouteurA");
  B = await seedOrg(owner, "RouteurB");
});
afterAll(async () => {
  await owner.close();
  await app.close();
});

describe("transcriptions et propositions (migration 0026)", () => {
  it("RLS forcée ; le salarié ne lit aucune ligne, même de son propre vocal", async () => {
    const v = await vocal(A);
    await transcript(A, v.report);
    await suggestion(A, v);
    for (const t of ["field_report_transcripts", "mission_suggestions"]) {
      const f = await owner.db.execute<{ forced: boolean }>(sql`select relforcerowsecurity as forced from pg_class where relname = ${t}`);
      expect(f[0]!.forced).toBe(true);
      expect((await rows(A, "ADMIN", sql`select 1 from ${sql.identifier(t)}`)).length).toBeGreaterThan(0);
      expect(await rows(A, "FIELD", sql`select 1 from ${sql.identifier(t)}`)).toHaveLength(0);
      expect(await rows(B, "ADMIN", sql`select 1 from ${sql.identifier(t)}`)).toHaveLength(0);
    }
  });

  it("seules les tâches de fond écrivent ; ni le salarié ni le dirigeant n'insèrent", async () => {
    const v = await vocal(A);
    await expect(transcript(A, v.report, "FIELD")).rejects.toThrow();
    await expect(transcript(A, v.report, "ADMIN")).rejects.toThrow();
    await transcript(A, v.report);
    await expect(suggestion(A, v, "FIELD")).rejects.toThrow();
    await expect(suggestion(A, v, "ADMIN")).rejects.toThrow();
    // Le dirigeant ne réécrit jamais un texte : seule la phrase d'effacement passe, et seulement à l'anonymisation (ADR-048).
    await expect(rows(A, "ADMIN", sql`update field_report_transcripts set text = 'autre' where report_id = ${v.report} returning report_id`)).rejects.toThrow();
  });

  it("une autre entreprise ne lit rien et ne peut rien écrire sur un vocal qui n'est pas le sien", async () => {
    const v = await vocal(A);
    await expect(transcript(B, v.report)).rejects.toThrow();
  });

  it("une transcription seulement pour un vocal ; texte obligatoire une fois faite", async () => {
    const p = await vocal(A, "PHOTO");
    await failsWith(transcript(A, p.report), /vocal introuvable/);
    const v = await vocal(A);
    await failsWith(rows(A, "SYSTEM", sql`insert into field_report_transcripts (report_id, organization_id, status, transcribed_at, route_status)
      values (${v.report}, ${A.orgId}, 'FAITE', now(), 'FAITE') returning report_id`), /field_report_transcripts_text/);
    await failsWith(rows(A, "SYSTEM", sql`insert into field_report_transcripts (report_id, organization_id, attempts) values (${v.report}, ${A.orgId}, 4) returning report_id`), /field_report_transcripts_attempts/);
  });

  it("une seule proposition par vocal, et seulement sur la mission du vocal", async () => {
    const v = await vocal(A);
    const w = await vocal(A);
    await transcript(A, v.report);
    await failsWith(suggestion(A, { mission: w.mission, report: v.report }), /hors de la mission/);
    await suggestion(A, v);
    await failsWith(suggestion(A, v), /mission_suggestions_report_uq/);
  });

  it("le dirigeant ne change que la décision, en son nom, une seule fois", async () => {
    const v = await vocal(A);
    await transcript(A, v.report);
    const id = await suggestion(A, v);
    await failsWith(rows(A, "ADMIN", sql`update mission_suggestions set summary = 'autre' where id = ${id} returning id`), /permission denied|seule la décision change|résumé ne s'efface/);
    await failsWith(rows(A, "ADMIN", sql`update mission_suggestions set summary = '—' where id = ${id} returning id`), /résumé ne s'efface/);
    await failsWith(rows(A, "ADMIN", sql`update mission_suggestions set state = 'FAITE', decided_by = ${A.fieldId}, decided_at = now() where id = ${id} returning id`), /décision/);
    await expect(rows(A, "FIELD", sql`update mission_suggestions set state = 'ECARTEE', decided_by = ${A.fieldId}, decided_at = now() where id = ${id} returning id`)).resolves.toHaveLength(0);
    await expect(rows(A, "ADMIN", sql`update mission_suggestions set state = 'ECARTEE', decided_by = ${A.adminId}, decided_at = now() where id = ${id} returning id`)).resolves.toHaveLength(1);
    await failsWith(rows(A, "ADMIN", sql`update mission_suggestions set state = 'FAITE', decided_by = ${A.adminId}, decided_at = now() where id = ${id} returning id`), /déjà prise/);
  });

  it("la liste des entreprises du passage « terrain » refuse tout appel hors tâche de fond (ajustement 1 de Nicolas)", async () => {
    for (const role of ["ADMIN", "FIELD"] as const) {
      await failsWith(rows(A, role, sql`select fieldjobs_private.orgs_with_vocal_work(now())`), /Réservé à la tâche de fond/);
    }
    await failsWith(app.db.execute(sql`select fieldjobs_private.orgs_with_vocal_work(now())`), /Réservé à la tâche de fond/);
  });

  it("la liste rend les 3 cas (à mettre par écrit, à ranger, à effacer) et rien d'autre", async () => {
    const C = await seedOrg(owner, "RouteurC");
    const list = async (now = new Date()) =>
      app.db.transaction(async (tx) => {
        await tx.execute(sql`select set_config('app.role', 'SYSTEM', true)`);
        return (await tx.execute<{ id: string }>(sql`select o as id from fieldjobs_private.orgs_with_vocal_work(${now.toISOString()}::timestamptz) o`)).map((r) => r.id);
      });
    const v = await vocal(C);
    expect(await list()).toContain(C.orgId); // vocal sans transcription
    await rows(C, "SYSTEM", sql`insert into field_report_transcripts (report_id, organization_id, status, text, transcribed_at, route_status)
      values (${v.report}, ${C.orgId}, 'FAITE', 'Bonjour', now(), 'A_FAIRE') returning report_id`);
    expect(await list()).toContain(C.orgId); // à ranger
    await rows(C, "SYSTEM", sql`update field_report_transcripts set route_status = 'FAITE' where report_id = ${v.report} returning report_id`);
    expect(await list()).not.toContain(C.orgId);
    expect(await list(new Date(Date.now() + 91 * 86_400_000))).toContain(C.orgId); // à effacer
    expect(await list(new Date(Date.now() + 89 * 86_400_000))).not.toContain(C.orgId);
  });
});
