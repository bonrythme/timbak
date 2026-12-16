import { listOrgsWithConservationWork, purgeUnconfirmedAccounts, withOrgContext, conservationNotices } from "@timbak/db";
import { appDb, changedTables, ownerDb, seedClient, seedDocument, seedFolder, seedMission, seedOrg, tableFingerprints, type SeededOrg } from "@timbak/db/testing";
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { createFakeSender, type EmailSender, type OutgoingEmail, type SendResult } from "../providers/email.js";
import { runConservation } from "./job.js";

/* Passage de nuit « conservation » (T4.3 1b, ADR-048). */
const owner = ownerDb();
const app = appDb();
afterAll(async () => {
  await app.close();
  await owner.close();
});
const at = (date: string) => new Date(`${date}T11:00:00Z`);
const noAccounts = async () => ({ deleted: 0, kept: 0 });
const lines: string[] = [];
const run = (o: SeededOrg, date: string, email: EmailSender = createFakeSender()) =>
  runConservation({ db: app.db, email, now: () => at(date), orgs: async () => [o.orgId], accounts: noAccounts, log: (e, f) => lines.push(JSON.stringify({ e, ...f })) });
const notices = (o: SeededOrg) => withOrgContext(app.db, { orgId: o.orgId, role: "SYSTEM" }, (tx) => tx.select().from(conservationNotices).orderBy(conservationNotices.createdAt));
const reportsLeft = async (missionId: string) =>
  (await owner.db.execute<{ n: number }>(sql`select count(*)::int as n from field_report_contents c join field_reports r on r.id = c.report_id where r.mission_id = ${missionId}`))[0]!.n;

function failingSender(outcome: "ERREUR" | "INCERTAIN" = "ERREUR"): EmailSender & { sentEmails: OutgoingEmail[]; fail: boolean } {
  const s = {
    sentEmails: [] as OutgoingEmail[],
    fail: true,
    async sendLoginCode() {},
    async sendEmail(msg: OutgoingEmail): Promise<SendResult> {
      if (s.fail) return { ok: false, outcome };
      s.sentEmails.push(msg);
      return { ok: true };
    },
  };
  return s;
}

describe("runConservation", () => {
  it("crée un avis, envoie l'email, n'efface rien avant 30 jours, puis efface", async () => {
    const o = await seedOrg(owner, "Nuit 1");
    const m = await seedMission(owner, o, { photos: 2, closedAt: at("2023-12-20"), title: "Salle de bain" });
    const email = createFakeSender();
    const r1 = await run(o, "2026-12-16", email);
    expect(r1).toMatchObject({ avisCrees: 1, emailsEnvoyes: 1, photos: 0 });
    expect(email.sentEmails).toHaveLength(1);
    expect(email.sentEmails[0]!.subject).toBe("Timbak : des fichiers anciens seront effacés le 15 janvier");
    expect(email.sentEmails[0]!.text).toContain("2 photos de la mission « Salle de bain »");
    expect((await run(o, "2027-01-14")).photos).toBe(0);
    expect(await reportsLeft(m.id)).toBe(2);
    expect((await run(o, "2027-01-15")).photos).toBe(2);
    expect(await reportsLeft(m.id)).toBe(0);
    const [n] = await notices(o);
    expect(n!.doneAt).not.toBeNull();
  });

  it("email en échec : retenté chaque nuit, aucun effacement tant qu'il n'est pas parti", async () => {
    const o = await seedOrg(owner, "Nuit 2");
    const m = await seedMission(owner, o, { photos: 1, closedAt: at("2023-12-01") });
    const email = failingSender("INCERTAIN");
    expect(await run(o, "2026-12-16", email)).toMatchObject({ avisCrees: 1, emailsEchoues: 1 });
    expect((await run(o, "2027-01-20", email)).photos).toBe(0);
    expect(await reportsLeft(m.id)).toBe(1);
    email.fail = false;
    expect(await run(o, "2027-01-21", email)).toMatchObject({ emailsEnvoyes: 1, photos: 0 });
    // La date annoncée suit l'email parti en retard (revue Fable, petit 3).
    expect((await notices(o))[0]!.purgeOn).toBe("2027-02-20");
    expect((await run(o, "2027-02-19", email)).photos).toBe(0);
    expect((await run(o, "2027-02-20", email)).photos).toBe(1);
  });

  it("30 échecs : avis abandonné et annulé ; les éléments repartent dans un nouvel avis la semaine suivante (revue Fable I3)", async () => {
    const o = await seedOrg(owner, "Nuit abandon");
    const m = await seedMission(owner, o, { photos: 1, closedAt: at("2023-12-01") });
    const email = failingSender();
    for (let d = 0; d < 30; d++) await run(o, new Date(Date.UTC(2026, 11, 16 + d)).toISOString().slice(0, 10), email);
    const [first] = await notices(o);
    expect(first).toMatchObject({ emailStatus: "ABANDON", emailAttempts: 30 });
    expect(first!.cancelledAt).not.toBeNull();
    email.fail = false;
    expect(await run(o, "2027-01-20", email)).toMatchObject({ avisCrees: 1, emailsEnvoyes: 1, photos: 0 });
    expect(await reportsLeft(m.id)).toBe(1);
    expect((await run(o, "2027-02-19", email)).photos).toBe(1);
  });

  it("deux dirigeants, un email refusé : l'avis compte comme parti, personne n'est relancé chaque nuit (revue Fable, petit 1)", async () => {
    const o = await seedOrg(owner, "Nuit deux");
    await owner.db.execute(sql`insert into users (organization_id, email, display_name, role) values (${o.orgId}, ${`refus-${crypto.randomUUID().slice(0, 8)}@exemple.fr`}, 'Associé', 'ADMIN')`);
    await seedMission(owner, o, { photos: 1, closedAt: at("2023-12-01") });
    const sent: string[] = [];
    const email: EmailSender = {
      async sendLoginCode() {},
      async sendEmail(msg) {
        if (msg.to.startsWith("refus-")) return { ok: false, outcome: "ERREUR" };
        sent.push(msg.to);
        return { ok: true };
      },
    };
    expect(await run(o, "2026-12-16", email)).toMatchObject({ emailsEnvoyes: 1 });
    await run(o, "2026-12-17", email);
    expect(sent).toHaveLength(1);
  });

  it("deux passages en même temps : un seul avis (revue Fable, petit 2)", async () => {
    const o = await seedOrg(owner, "Nuit double");
    await seedMission(owner, o, { photos: 1, closedAt: at("2023-12-01") });
    await Promise.all([run(o, "2026-12-16"), run(o, "2026-12-16")]);
    expect(await notices(o)).toHaveLength(1);
  });

  it("dossier rangé depuis 3 ans dont la mission est encore ouverte : l'entreprise est bien traitée la nuit (revue Fable I4)", async () => {
    const o = await seedOrg(owner, "Nuit dossier");
    const c = await seedClient(owner, o);
    const m = await seedMission(owner, o, { closedAt: null });
    await seedFolder(owner, o, { clientId: c, missionId: m.id, archivedAt: at("2023-11-01"), receivedAt: at("2023-10-01") });
    expect(await listOrgsWithConservationWork(app.db, at("2026-12-16"))).toContain(o.orgId);
  });

  it("mission rouverte après l'avis : avis annulé, rien effacé", async () => {
    const o = await seedOrg(owner, "Nuit 3");
    const m = await seedMission(owner, o, { photos: 1, closedAt: at("2023-12-01") });
    await run(o, "2026-12-16");
    await owner.db.execute(sql`update missions set status = 'COMMENCEE', closed_at = null where id = ${m.id}`);
    expect(await run(o, "2027-01-20")).toMatchObject({ avisAnnules: 1, photos: 0 });
    expect(await reportsLeft(m.id)).toBe(1);
    expect((await notices(o))[0]!.cancelledAt).not.toBeNull();
  });

  it("un avis par semaine au plus", async () => {
    const o = await seedOrg(owner, "Nuit 4");
    await seedMission(owner, o, { photos: 1, closedAt: at("2023-12-01") });
    await run(o, "2026-12-16");
    await seedMission(owner, o, { photos: 1, closedAt: at("2023-12-20") });
    expect((await run(o, "2026-12-20")).avisCrees).toBe(0);
    expect((await run(o, "2026-12-23")).avisCrees).toBe(1);
  });

  it("liste blanche : seules les tables prévues changent ; factures, devis, signature, audit intacts", async () => {
    const o = await seedOrg(owner, "Nuit 5");
    const c = await seedClient(owner, o);
    await seedMission(owner, o, { photos: 1, vocals: 1, closedAt: at("2023-11-01") });
    const f = await seedFolder(owner, o, { clientId: c, archivedAt: at("2023-11-01"), receivedAt: at("2023-10-01") });
    await seedDocument(owner, o, { importedAt: at("2023-10-01"), signedAt: at("2023-10-02"), folderFileId: f.fileId });
    await seedDocument(owner, o, { importedAt: at("2020-01-01"), signedAt: at("2021-11-01") });
    await run(o, "2026-12-16");
    const before = await tableFingerprints(owner, o.orgId);
    const r = await run(o, "2027-01-20");
    expect(r).toMatchObject({ photos: 1, vocaux: 1, fichiers: 1, documents: 1 });
    const after = await tableFingerprints(owner, o.orgId);
    expect(changedTables(before, after)).toEqual(["conservation_notices", "external_document_files", "field_report_contents", "field_reports", "folder_file_contents", "folder_files"]);
  });

  it("une entreprise en erreur n'arrête pas les autres ; journal en nombres seulement", async () => {
    const o = await seedOrg(owner, "Nuit 6");
    await seedMission(owner, o, { photos: 1, closedAt: at("2023-12-01"), title: "Chez Mme Hoarau" });
    lines.length = 0;
    const r = await runConservation({ db: app.db, email: createFakeSender(), now: () => at("2026-12-16"), orgs: async () => ["00000000-0000-4000-8000-00000000dead", o.orgId], accounts: noAccounts, log: (e, f) => lines.push(JSON.stringify({ e, ...f })) });
    expect(r.avisCrees).toBe(1);
    expect(lines.join("\n")).not.toMatch(/Hoarau|@|Nuit 6/);
  });
});

describe("comptes jamais confirmés", () => {
  const seedAccount = async (label: string, daysAgo: number) => {
    const [org] = await owner.db.execute<{ id: string }>(sql`insert into organizations (name, created_at) values (${label}, now() - make_interval(days => ${daysAgo})) returning id`);
    const [u] = await owner.db.execute<{ id: string }>(sql`insert into users (organization_id, email, display_name, role, created_at)
      values (${org!.id}, ${`${crypto.randomUUID()}@example.test`}, 'Dirigeant', 'ADMIN', now() - make_interval(days => ${daysAgo})) returning id`);
    return { orgId: org!.id, userId: u!.id };
  };
  const exists = async (orgId: string) => (await owner.db.execute(sql`select 1 from organizations where id = ${orgId}`)).length === 1;

  it("8 jours sans session : effacé ; 6 jours : gardé ; session même expirée : gardé ; code récent : gardé ; ligne métier : gardé", async () => {
    const gone = await seedAccount("Jamais venu", 8);
    await owner.db.execute(sql`insert into login_codes (organization_id, user_id, code_hash, expires_at, created_at, consumed_at) values (${gone.orgId}, ${gone.userId}, ${Buffer.alloc(32, 2)}, now() - interval '8 days', now() - interval '8 days', now() - interval '8 days')`);
    const young = await seedAccount("Trop récent", 6);
    const session = await seedAccount("Venu une fois", 30);
    await owner.db.execute(sql`insert into sessions (organization_id, user_id, token_hash, expires_at, created_at) values (${session.orgId}, ${session.userId}, ${Buffer.from(crypto.randomUUID())}, now() - interval '1 day', now() - interval '20 days')`);
    const code = await seedAccount("Code en cours", 30);
    await owner.db.execute(sql`insert into login_codes (organization_id, user_id, code_hash, expires_at) values (${code.orgId}, ${code.userId}, ${Buffer.alloc(32, 3)}, now() + interval '10 minutes')`);
    const data = await seedAccount("Données", 30);
    await owner.db.execute(sql`insert into clients (organization_id, name, created_by) values (${data.orgId}, 'Client', ${data.userId})`);
    const r = await purgeUnconfirmedAccounts(app.db, new Date());
    expect(r.deleted).toBeGreaterThanOrEqual(1);
    expect(await exists(gone.orgId)).toBe(false);
    expect(await exists(young.orgId)).toBe(true);
    expect(await exists(session.orgId)).toBe(true);
    expect(await exists(code.orgId)).toBe(true);
    expect(await exists(data.orgId)).toBe(true);
  });

  it("une entreprise active (salarié jamais connecté compris) n'est jamais touchée", async () => {
    const o = await seedOrg(owner, "Active");
    await owner.db.execute(sql`update organizations set created_at = now() - interval '60 days' where id = ${o.orgId}`);
    await purgeUnconfirmedAccounts(app.db, new Date());
    expect(await exists(o.orgId)).toBe(true);
  });

  it("la liste des entreprises du passage ne renvoie que des identifiants", async () => {
    const ids = await listOrgsWithConservationWork(app.db, new Date());
    for (const id of ids) expect(id).toMatch(/^[0-9a-f-]{36}$/);
  });
});
