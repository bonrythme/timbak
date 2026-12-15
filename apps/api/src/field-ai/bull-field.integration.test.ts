import { appDb, ownerDb, seedOrg } from "@timbak/db/testing";
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { createFakeLlm } from "../providers/llm.js";
import { createFakeTranscriber } from "../providers/transcriber.js";
import { createBullFieldEnqueue, fieldJobId, startFieldWorker } from "./bull-field.js";

/* T3.2 étape 2 (ADR-040) — file « terrain » sur Redis : pas de doublon, planifications uniques, vocal → texte → carte. */
const app = appDb();
const owner = ownerDb();
const REDIS = process.env["REDIS_URL"] ?? "redis://localhost:6379";
afterAll(async () => {
  await app.close();
  await owner.close();
});

describe("file « terrain »", () => {
  it("un vocal mis deux fois en file n'y est qu'une fois ; un nouvel essai différé a son propre identifiant", async () => {
    const q = createBullFieldEnqueue(REDIS);
    await q.queue.pause();
    const id = crypto.randomUUID();
    await q.transcribe("org", id);
    await q.transcribe("org", id);
    await q.transcribe("org", id, 60_000);
    const jobs = (await q.queue.getJobs(["waiting", "delayed", "prioritized"])).filter((j) => j.id?.includes(id));
    expect(jobs.map((j) => j.id).sort()).toEqual([fieldJobId("transcrire", id, 0), fieldJobId("transcrire", id, 60_000)].sort());
    for (const j of jobs) await j.remove();
    await q.queue.resume();
    await q.close();
  });

  it("deux démarrages : chaque planification n'existe qu'une fois ; le worker met le vocal par écrit et le range", async () => {
    const o = await seedOrg(owner, "BullTerrain");
    const [m] = await owner.db.execute<{ id: string }>(sql`insert into missions (organization_id, title, status, started_at, created_by)
      values (${o.orgId}, 'Cuisine', 'COMMENCEE', now(), ${o.adminId}) returning id`);
    await owner.db.execute(sql`insert into mission_assignees (organization_id, mission_id, user_id, assigned_by) values (${o.orgId}, ${m!.id}, ${o.fieldId}, ${o.adminId})`);
    const report = crypto.randomUUID();
    await owner.db.execute(sql`insert into field_reports (id, organization_id, mission_id, author_id, kind, mime, byte_size, duration_ms, sha256, captured_at)
      values (${report}, ${o.orgId}, ${m!.id}, ${o.fieldId}, 'VOCAL', 'audio/webm', 1000, 3000, ${Buffer.alloc(32, 2)}, now())`);
    await owner.db.execute(sql`insert into field_report_contents (report_id, organization_id, content) values (${report}, ${o.orgId}, ${Buffer.alloc(1000, 7)})`);

    const llm = createFakeLlm([{ step: { kind: "final", final: { intent: "OPPORTUNITE", summary: "Devis terrasse demandé", statusHint: null, incident: false, catalogItemId: null } } }]);
    const deps = { db: app.db, redisUrl: REDIS, transcriber: createFakeTranscriber("Le client veut aussi un devis pour la terrasse."), llm };
    const w1 = await startFieldWorker(deps);
    await w1.close();
    const w = await startFieldWorker(deps);
    const schedulers = (await w.enqueue.queue.getJobSchedulers()).map((s) => s.key).sort();
    expect(schedulers.filter((k) => k.startsWith("terrain-"))).toEqual(["terrain-purge", "terrain-rattrapage"]);

    await w.enqueue.transcribe(o.orgId, report);
    let card: { intent: string }[] = [];
    for (let i = 0; i < 100 && card.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 50));
      card = [...(await owner.db.execute<{ intent: string }>(sql`select intent from mission_suggestions where report_id = ${report}`))];
    }
    expect(card).toEqual([{ intent: "OPPORTUNITE" }]);
    await w.close();
  });
});
