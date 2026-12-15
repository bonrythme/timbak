import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  applyStatusSuggestion,
  claimRouting,
  claimTranscript,
  decideSuggestion,
  ensureTranscript,
  failExhaustedClaims,
  listOrgsWithVocalWork,
  listVocalsToPurge,
  listVocalsToSweep,
  releaseTranscript,
  retryTranscript,
  saveRouting,
  saveTranscript,
} from "./field-ai.js";
import { getMission, listReports } from "./missions.js";
import { withOrgContext, type OrgContext } from "./org-context.js";
import { appDb, ownerDb, seedOrg, type SeededOrg } from "./test-helpers.js";

/* T3.2 étape 2 (ADR-040) : prise unique, essais et délais en base, relance unique, décisions, purge, rattrapage. */
const owner = ownerDb();
const app = appDb();
let A: SeededOrg;
let B: SeededOrg;

type Role = "ADMIN" | "FIELD" | "SYSTEM";
const ctx = (o: SeededOrg, role: Role): OrgContext => ({ orgId: o.orgId, userId: role === "FIELD" ? o.fieldId : o.adminId, role });
const as = <T>(o: SeededOrg, role: Role, fn: Parameters<typeof withOrgContext<T>>[2]) => withOrgContext<T>(app.db, ctx(o, role), fn);
const sys = <T>(o: SeededOrg, fn: Parameters<typeof withOrgContext<T>>[2]) => as<T>(o, "SYSTEM", fn);
const now = new Date();
const later = (ms: number) => new Date(now.getTime() + ms);

async function mission(o: SeededOrg, status = "COMMENCEE"): Promise<string> {
  const started = status === "A_FAIRE" ? null : now.toISOString();
  const closed = status === "TERMINEE" || status === "ANNULEE" ? now.toISOString() : null;
  const [m] = await as(o, "ADMIN", (tx) =>
    tx.execute<{ id: string }>(sql`insert into missions (organization_id, title, status, started_at, closed_at, created_by)
      values (${o.orgId}, 'Salle de bain', ${status}, ${started}::timestamptz, ${closed}::timestamptz, ${o.adminId}) returning id`),
  );
  await as(o, "ADMIN", (tx) => tx.execute(sql`insert into mission_assignees (organization_id, mission_id, user_id, assigned_by) values (${o.orgId}, ${m!.id}, ${o.fieldId}, ${o.adminId})`));
  return m!.id;
}
async function report(o: SeededOrg, m: string, kind: "PHOTO" | "VOCAL" = "VOCAL", receivedAt = now): Promise<string> {
  const id = crypto.randomUUID();
  await owner.db.execute(sql`insert into field_reports (id, organization_id, mission_id, author_id, kind, mime, byte_size, duration_ms, sha256, captured_at, received_at)
    values (${id}, ${o.orgId}, ${m}, ${o.fieldId}, ${kind}, ${kind === "PHOTO" ? "image/jpeg" : "audio/webm"}, 1000, ${kind === "VOCAL" ? 3000 : null}, ${Buffer.alloc(32, 1)},
            ${receivedAt.toISOString()}::timestamptz, ${receivedAt.toISOString()}::timestamptz)`);
  return id;
}
const row = async (id: string) =>
  (await owner.db.execute<Record<string, unknown>>(sql`select * from field_report_transcripts where report_id = ${id}`))[0];

/** Vocal mis par écrit et rangé avec une carte Statut. */
async function withCard(o: SeededOrg, missionStatus = "COMMENCEE", hint: "COMMENCEE" | "TERMINEE" = "TERMINEE") {
  const m = await mission(o);
  const r = await report(o, m);
  await sys(o, async (tx) => {
    await ensureTranscript(tx, r);
    await claimTranscript(tx, r, now);
    await saveTranscript(tx, r, { text: "Le chantier est terminé.", audioSeconds: 3 }, now);
    const c = await claimRouting(tx, r, now);
    await saveRouting(tx, c!, { intent: "STATUT", summary: "Chantier terminé", statusHint: hint, incident: false, catalogItemId: null });
  });
  if (missionStatus !== "COMMENCEE") await owner.db.execute(sql`update missions set status = ${missionStatus}, closed_at = now() where id = ${m}`);
  const [s] = await owner.db.execute<{ id: string }>(sql`select id from mission_suggestions where report_id = ${r}`);
  return { m, r, s: s!.id };
}

beforeAll(async () => {
  A = await seedOrg(owner, "VocauxA");
  B = await seedOrg(owner, "VocauxB");
});
afterAll(async () => {
  await owner.close();
  await app.close();
});

describe("vocaux mis par écrit et rangés (fonctions de base)", () => {
  it("une photo n'a pas de ligne ; un vocal en a une seule", async () => {
    const m = await mission(A);
    const p = await report(A, m, "PHOTO");
    const v = await report(A, m);
    await sys(A, async (tx) => {
      await ensureTranscript(tx, p);
      await ensureTranscript(tx, v);
      await ensureTranscript(tx, v);
    });
    expect(await row(p)).toBeUndefined();
    expect(await row(v)).toMatchObject({ status: "A_FAIRE", attempts: 0 });
  });

  it("deux prises simultanées : une seule gagne", async () => {
    const v = await report(A, await mission(A));
    await sys(A, (tx) => ensureTranscript(tx, v));
    const got = await Promise.all([sys(A, (tx) => claimTranscript(tx, v, now)), sys(A, (tx) => claimTranscript(tx, v, now))]);
    expect(got.filter(Boolean)).toHaveLength(1);
  });

  it("une prise abandonnée est reprise après 10 minutes, pas avant", async () => {
    const v = await report(A, await mission(A));
    await sys(A, async (tx) => {
      await ensureTranscript(tx, v);
      await claimTranscript(tx, v, now);
    });
    expect(await sys(A, (tx) => claimTranscript(tx, v, later(9 * 60_000)))).toBeNull();
    expect(await sys(A, (tx) => claimTranscript(tx, v, later(11 * 60_000)))).toMatchObject({ attempts: 2 });
  });

  it("le délai d'attente est respecté par la prise et le rattrapage ; au 3e échec, plus de prise", async () => {
    const v = await report(A, await mission(A));
    await sys(A, async (tx) => {
      await ensureTranscript(tx, v);
      await claimTranscript(tx, v, now);
      await releaseTranscript(tx, v, { failure: "INDISPONIBLE", final: false, retryAt: later(60_000) });
    });
    expect(await sys(A, (tx) => claimTranscript(tx, v, later(30_000)))).toBeNull();
    expect((await sys(A, (tx) => listVocalsToSweep(tx, later(30_000)))).transcribe).not.toContain(v);
    expect((await sys(A, (tx) => listVocalsToSweep(tx, later(61_000)))).transcribe).toContain(v);
    await sys(A, async (tx) => {
      await claimTranscript(tx, v, later(61_000));
      await releaseTranscript(tx, v, { failure: "INDISPONIBLE", final: false, retryAt: later(400_000) });
      await claimTranscript(tx, v, later(400_000));
      await releaseTranscript(tx, v, { failure: "DELAI", final: true, retryAt: null });
    });
    expect(await row(v)).toMatchObject({ status: "ECHEC", failure: "DELAI", attempts: 3 });
    expect(await sys(A, (tx) => claimTranscript(tx, v, later(86_400_000)))).toBeNull();
  });

  it("aucune parole : rien à ranger, aucune carte (ajustement 4)", async () => {
    const v = await report(A, await mission(A));
    const toRoute = await sys(A, async (tx) => {
      await ensureTranscript(tx, v);
      await claimTranscript(tx, v, now);
      return saveTranscript(tx, v, { text: "  ", audioSeconds: 2 }, now);
    });
    expect(toRoute).toBe(false);
    expect(await row(v)).toMatchObject({ status: "FAITE", route_status: "FAITE" });
    expect(await sys(A, (tx) => claimRouting(tx, v, now))).toBeNull();
  });

  it("rangement : une seule prise à la fois, reprise après 10 min, une seule proposition", async () => {
    const m = await mission(A);
    const v = await report(A, m);
    await sys(A, async (tx) => {
      await ensureTranscript(tx, v);
      await claimTranscript(tx, v, now);
      await saveTranscript(tx, v, { text: "Il manque de la colle", audioSeconds: 2 }, now);
    });
    const got = await Promise.all([sys(A, (tx) => claimRouting(tx, v, now)), sys(A, (tx) => claimRouting(tx, v, now))]);
    expect(got.filter(Boolean)).toHaveLength(1);
    expect(await sys(A, (tx) => claimRouting(tx, v, later(5 * 60_000)))).toBeNull();
    const again = await sys(A, (tx) => claimRouting(tx, v, later(11 * 60_000)));
    expect(again).toMatchObject({ attempts: 2, text: "Il manque de la colle", missionId: m });
    const s = { intent: "RESSOURCE" as const, summary: "Colle", statusHint: null, incident: false, catalogItemId: null };
    await sys(A, (tx) => saveRouting(tx, again!, s));
    await sys(A, (tx) => saveRouting(tx, again!, s));
    const n = await owner.db.execute<{ n: number }>(sql`select count(*)::int as n from mission_suggestions where report_id = ${v}`);
    expect(n[0]!.n).toBe(1);
    expect(await row(v)).toMatchObject({ route_status: "FAITE" });
  });

  it("« Réessayer » : un seul relancement même en parallèle ; mauvaise mission → introuvable (ajustement 4)", async () => {
    const m = await mission(A);
    const v = await report(A, m);
    await sys(A, async (tx) => {
      await ensureTranscript(tx, v);
      await claimTranscript(tx, v, now);
      await releaseTranscript(tx, v, { failure: "REFUS", final: true, retryAt: null });
    });
    const otherMission = await mission(A);
    expect(await sys(A, (tx) => retryTranscript(tx, otherMission, v, now))).toBe("INTROUVABLE");
    expect(await sys(B, (tx) => retryTranscript(tx, m, v, now))).toBe("INTROUVABLE");
    const r = await Promise.all([sys(A, (tx) => retryTranscript(tx, m, v, now)), sys(A, (tx) => retryTranscript(tx, m, v, now))]);
    expect(r.sort()).toEqual(["PAS_EN_ECHEC", "RELANCE"]);
    expect(await row(v)).toMatchObject({ status: "A_FAIRE", attempts: 0, failure: null });
    await sys(A, async (tx) => {
      await claimTranscript(tx, v, now);
      await releaseTranscript(tx, v, { failure: "REFUS", final: true, retryAt: null });
    });
    expect(await sys(A, (tx) => retryTranscript(tx, m, v, now))).toBe("DEJA_RELANCE");
  });

  it("« Marquer terminé » : statut et décision ensemble ; carte périmée ou rejouée → rien ne change", async () => {
    const c = await withCard(A);
    const ok = await as(A, "ADMIN", (tx) => applyStatusSuggestion(tx, c.m, c.s, "TERMINEE", A.adminId, now));
    expect(ok).toMatchObject({ mission: { status: "TERMINEE" }, suggestion: { state: "FAITE" } });
    expect(await as(A, "ADMIN", (tx) => applyStatusSuggestion(tx, c.m, c.s, "TERMINEE", A.adminId, now))).toEqual({ error: "DEJA_DECIDEE" });

    const d = await withCard(A, "ANNULEE", "COMMENCEE");
    expect(await as(A, "ADMIN", (tx) => applyStatusSuggestion(tx, d.m, d.s, "COMMENCEE", A.adminId, now))).toEqual({ error: "STATUT_IMPOSSIBLE" });
    expect((await as(A, "ADMIN", (tx) => getMission(tx, d.m)))?.status).toBe("ANNULEE");
    expect((await owner.db.execute<{ state: string }>(sql`select state from mission_suggestions where id = ${d.s}`))[0]!.state).toBe("PROPOSEE");
    expect(await as(B, "ADMIN", (tx) => decideSuggestion(tx, d.m, d.s, "ECARTEE", B.adminId, now))).toEqual({ error: "INTROUVABLE" });
    expect(await as(A, "ADMIN", (tx) => decideSuggestion(tx, d.m, d.s, "ECARTEE", A.adminId, now))).toMatchObject({ state: "ECARTEE" });
  });

  it("fil du dirigeant : texte, proposition et « À regarder »", async () => {
    const c = await withCard(A);
    expect((await as(A, "ADMIN", (tx) => getMission(tx, c.m)))?.toReview).toBe(true);
    const list = await as(A, "ADMIN", (tx) => listReports(tx, c.m));
    expect(list[0]).toMatchObject({
      transcript: { status: "FAITE", text: "Le chantier est terminé.", canRetry: false },
      suggestion: { id: c.s, intent: "STATUT", statusHint: "TERMINEE", state: "PROPOSEE", catalogItemLabel: null },
    });
    await as(A, "ADMIN", (tx) => decideSuggestion(tx, c.m, c.s, "ECARTEE", A.adminId, now));
    expect((await as(A, "ADMIN", (tx) => getMission(tx, c.m)))?.toReview).toBe(false);
    expect(await as(B, "ADMIN", (tx) => listReports(tx, c.m))).toEqual([]);
  });

  it("purge : mis par écrit depuis 91 jours oui, 89 non ; échec jamais", async () => {
    const C = await seedOrg(owner, "VocauxPurge");
    const m = await mission(C);
    const done = await report(C, m);
    const failed = await report(C, m);
    await sys(C, async (tx) => {
      for (const v of [done, failed]) {
        await ensureTranscript(tx, v);
        await claimTranscript(tx, v, now);
      }
      await saveTranscript(tx, done, { text: "Bonjour", audioSeconds: 1 }, now);
      await releaseTranscript(tx, failed, { failure: "REFUS", final: true, retryAt: null });
    });
    expect(await sys(C, (tx) => listVocalsToPurge(tx, later(89 * 86_400_000)))).toEqual([]);
    expect(await sys(C, (tx) => listVocalsToPurge(tx, later(91 * 86_400_000)))).toEqual([done]);
    expect(await sys(C, (tx) => listVocalsToPurge(tx, later(400 * 86_400_000)))).toEqual([done]);
    expect(await listOrgsWithVocalWork(app.db, later(91 * 86_400_000))).toContain(C.orgId);
  });

  it("rattrapage : vocal oublié de moins de 7 jours repris, plus ancien non ; rangement bloqué repris", async () => {
    const C = await seedOrg(owner, "VocauxRattrapage");
    const m = await mission(C);
    const fresh = await report(C, m);
    const old = await report(C, m, "VOCAL", later(-8 * 86_400_000));
    const toRoute = await report(C, m);
    await sys(C, async (tx) => {
      await ensureTranscript(tx, toRoute);
      await claimTranscript(tx, toRoute, now);
      await saveTranscript(tx, toRoute, { text: "Bonjour", audioSeconds: 1 }, now);
    });
    const s = await sys(C, (tx) => listVocalsToSweep(tx, now));
    expect(s.transcribe).toContain(fresh);
    expect(s.transcribe).not.toContain(old);
    expect(s.route).toEqual([toRoute]);
    expect(await listOrgsWithVocalWork(app.db, now)).toContain(C.orgId);
  });

  it("prise abandonnée 3 fois : passe en échec au rattrapage, [Réessayer] possible, plus jamais remise en file (revue I3)", async () => {
    const m = await mission(A);
    const r = await report(A, m);
    await sys(A, (tx) => ensureTranscript(tx, r));
    for (let i = 0; i < 3; i++) expect(await sys(A, (tx) => claimTranscript(tx, r, later(i * 11 * 60_000)))).not.toBeNull();
    const t = later(40 * 60_000);
    expect(await sys(A, (tx) => claimTranscript(tx, r, t))).toBeNull();
    expect((await sys(A, (tx) => listVocalsToSweep(tx, t))).transcribe).not.toContain(r);
    expect(await sys(A, (tx) => failExhaustedClaims(tx, t))).toBeGreaterThanOrEqual(1);
    expect(await row(r)).toMatchObject({ status: "ECHEC", failure: "INDISPONIBLE" });
    expect((await as(A, "ADMIN", (tx) => listReports(tx, m))).find((x) => x.id === r)?.transcript).toMatchObject({ status: "ECHEC", canRetry: true });
    // Même chose côté rangement : la ligne n'est jamais bloquée « en cours ».
    const r2 = await report(A, m);
    await sys(A, async (tx) => {
      await ensureTranscript(tx, r2);
      await claimTranscript(tx, r2, now);
      await saveTranscript(tx, r2, { text: "Il manque du joint.", audioSeconds: 3 }, now);
    });
    for (let i = 0; i < 3; i++) expect(await sys(A, (tx) => claimRouting(tx, r2, later(i * 11 * 60_000)))).not.toBeNull();
    await sys(A, (tx) => failExhaustedClaims(tx, t));
    expect(await row(r2)).toMatchObject({ route_status: "ECHEC" });
    expect((await sys(A, (tx) => listVocalsToSweep(tx, t))).route).not.toContain(r2);
  });

  it("aucune parole détectée : le son n'est jamais purgé, faute de texte à garder (revue I4)", async () => {
    const m = await mission(A);
    const r = await report(A, m);
    const old = new Date(now.getTime() - 91 * 86_400_000);
    await sys(A, async (tx) => {
      await ensureTranscript(tx, r);
      await claimTranscript(tx, r, old);
      await saveTranscript(tx, r, { text: "   ", audioSeconds: 3 }, old);
    });
    expect(await sys(A, (tx) => listVocalsToPurge(tx, now))).not.toContain(r);
    const C = await seedOrg(owner, "VocauxVide");
    const mc = await mission(C);
    const rc = await report(C, mc);
    await sys(C, async (tx) => {
      await ensureTranscript(tx, rc);
      await claimTranscript(tx, rc, old);
      await saveTranscript(tx, rc, { text: "", audioSeconds: 3 }, old);
    });
    expect(await listOrgsWithVocalWork(app.db, now)).not.toContain(C.orgId);
  });

  it("[Réessayer] sur un vocal de plus de 7 jours : repris par le rattrapage (revue M1)", async () => {
    const C = await seedOrg(owner, "VocauxVieux");
    const m = await mission(C);
    const r = await report(C, m, "VOCAL", new Date(now.getTime() - 8 * 86_400_000));
    await sys(C, async (tx) => {
      await ensureTranscript(tx, r);
      await claimTranscript(tx, r, now);
      await releaseTranscript(tx, r, { failure: "REFUS", final: true, retryAt: null });
    });
    expect(await sys(C, (tx) => retryTranscript(tx, m, r, now))).toBe("RELANCE");
    expect((await sys(C, (tx) => listVocalsToSweep(tx, later(1000)))).transcribe).toContain(r);
    expect(await listOrgsWithVocalWork(app.db, later(1000))).toContain(C.orgId);
  });
});
