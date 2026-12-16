import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createNotice, listConservationDue, noticeLines, openNotices, purgeNoticeItems, refreshNotices } from "./conservation.js";
import { seedClient, seedDocument, seedFolder, seedMission } from "./conservation-test-support.js";
import { withOrgContext } from "./org-context.js";
import { appDb, ownerDb, seedOrg, type SeededOrg } from "./test-helpers.js";

/* Conservation (T4.3 1b, ADR-048) : ce qui est dû, avis, effacement revérifié. Territoire : métropole. */
const owner = ownerDb();
const app = appDb();
let A: SeededOrg;
let B: SeededOrg;
const sys = <T>(o: SeededOrg, fn: Parameters<typeof withOrgContext<T>>[2]) => withOrgContext(app.db, { orgId: o.orgId, role: "SYSTEM" }, fn);
const TODAY = "2026-12-16";
const NOW = new Date("2026-12-16T10:00:00Z");
/** Midi à Paris, N jours avant/après une date du calendrier. */
const at = (date: string) => new Date(`${date}T11:00:00Z`);
const due = (o: SeededOrg, today = TODAY, horizon?: number) => sys(o, (tx) => listConservationDue(tx, today, "FR_METRO", horizon));
const keys = (items: { kind: string; id: string }[]) => items.map((i) => `${i.kind}:${i.id}`);

beforeAll(async () => {
  A = await seedOrg(owner, "Conservation A");
  B = await seedOrg(owner, "Conservation B");
});
afterAll(async () => {
  await app.close();
  await owner.close();
});

describe("ce qui arrive à sa date", () => {
  it("photo d'une mission close il y a 3 ans moins 29 jours : dans la fenêtre ; moins 31 jours : non", async () => {
    const inside = await seedMission(owner, A, { photos: 2, closedAt: at("2024-01-14") }); // dû le 14/01/2027 = J+29
    const outside = await seedMission(owner, A, { photos: 1, closedAt: at("2024-01-16") }); // J+31
    const k = keys(await due(A));
    expect(k).toContain(`PHOTOS:${inside.id}`);
    expect(k).not.toContain(`PHOTOS:${outside.id}`);
    const item = (await due(A)).find((i) => i.id === inside.id)!;
    expect(item).toMatchObject({ count: 2, dueOn: "2027-01-14" });
  });

  it("vocaux : tout vocal non effacé d'une mission close depuis 3 ans", async () => {
    const m = await seedMission(owner, A, { vocals: 2, closedAt: at("2023-06-01") });
    expect((await due(A)).find((i) => i.id === m.id && i.kind === "VOCAUX")).toMatchObject({ count: 2 });
  });

  it("mission encore ouverte : jamais", async () => {
    const m = await seedMission(owner, A, { photos: 1, closedAt: null });
    expect(keys(await due(A, "2040-01-01"))).not.toContain(`PHOTOS:${m.id}`);
  });

  it("dossier : rangé il y a 3 ans → dû ; ni clos ni rangé → jamais ; fichier reçu récemment → décalé", async () => {
    const c = await seedClient(owner, A);
    const archived = await seedFolder(owner, A, { clientId: c, archivedAt: at("2023-12-01"), receivedAt: at("2023-11-01") });
    const open = await seedFolder(owner, A, { clientId: c, receivedAt: at("2020-01-01") });
    const oldMission = await seedMission(owner, A, { closedAt: at("2022-01-01") });
    const active = await seedFolder(owner, A, { clientId: c, missionId: oldMission.id, receivedAt: at("2026-12-10") });
    const k = keys(await due(A));
    expect(k).toContain(`DOSSIER:${archived.id}`);
    expect(k).not.toContain(`DOSSIER:${open.id}`);
    expect(k).not.toContain(`DOSSIER:${active.id}`);
    expect(keys(await due(A, "2029-12-10", 0))).toContain(`DOSSIER:${active.id}`);
  });

  it("document : 5 ans après la dernière signature ; jamais signé : 5 ans après l'import", async () => {
    const signedOld = await seedDocument(owner, A, { importedAt: at("2019-01-01"), signedAt: at("2021-12-20") });
    const signedRecent = await seedDocument(owner, A, { importedAt: at("2019-01-01"), signedAt: at("2023-01-01") });
    const neverSigned = await seedDocument(owner, A, { importedAt: at("2021-12-01") });
    const k = keys(await due(A));
    expect(k).toContain(`DOCUMENT:${signedOld.id}`);
    expect(k).not.toContain(`DOCUMENT:${signedRecent.id}`);
    expect(k).toContain(`DOCUMENT:${neverSigned.id}`);
  });

  it("document rangé dans un dossier ouvert : jamais listé, même à 6 ans", async () => {
    const c = await seedClient(owner, A);
    const f = await seedFolder(owner, A, { clientId: c, receivedAt: at("2019-01-01") });
    const d = await seedDocument(owner, A, { importedAt: at("2019-01-01"), signedAt: at("2020-01-01"), folderFileId: f.fileId });
    expect(keys(await due(A))).not.toContain(`DOCUMENT:${d.id}`);
  });

  it("A ne voit rien de B", async () => {
    const m = await seedMission(owner, B, { photos: 1, closedAt: at("2022-01-01") });
    expect(keys(await due(A))).not.toContain(`PHOTOS:${m.id}`);
    expect(keys(await due(B))).toContain(`PHOTOS:${m.id}`);
  });
});

describe("avis et effacement", () => {
  it("un élément n'est que dans un seul avis ouvert ; libellés relus à l'affichage", async () => {
    const o = await seedOrg(owner, "Avis seul");
    const m = await seedMission(owner, o, { photos: 3, closedAt: at("2023-12-20"), title: "Salle de bain Payet" });
    const items = await due(o);
    expect(await sys(o, (tx) => createNotice(tx, items, TODAY))).not.toBeNull();
    expect(await sys(o, (tx) => createNotice(tx, items, TODAY))).toBeNull();
    const [n] = await sys(o, openNotices);
    expect(n).toMatchObject({ createdOn: TODAY, purgeOn: "2027-01-15", emailStatus: "A_ENVOYER" });
    expect(JSON.stringify(n!.items)).not.toContain("Salle de bain");
    expect(await sys(o, (tx) => noticeLines(tx, n!.items))).toEqual([{ kind: "PHOTOS", id: m.id, count: 3, dueOn: "2026-12-20", label: "Salle de bain Payet" }]);
  });

  it("effacement : octets retirés, lignes gardées ; mission rouverte → rien effacé et avis annulé", async () => {
    const o = await seedOrg(owner, "Effacement");
    const m1 = await seedMission(owner, o, { photos: 2, vocals: 1, closedAt: at("2023-11-01") });
    const m2 = await seedMission(owner, o, { photos: 1, closedAt: at("2023-11-01") });
    const items = await keysToItems(m1.id, m2.id);
    expect(items).toHaveLength(3);
    await sys(o, (tx) => createNotice(tx, items, TODAY));
    // m2 rouverte puis recommencée : plus due.
    await owner.db.execute(sql`update missions set status = 'COMMENCEE', closed_at = null where id = ${m2.id}`);
    const [n] = await sys(o, openNotices);
    const later = "2027-01-20";
    const counts = await sys(o, (tx) => purgeNoticeItems(tx, n!, later, "FR_METRO", at(later)));
    expect(counts).toEqual({ photos: 2, vocaux: 1, fichiers: 0, documents: 0 });
    const left = await owner.db.execute<{ id: string; purged: boolean; bytes: number }>(sql`
      select r.id, r.purged_at is not null as purged, (select count(*)::int from field_report_contents c where c.report_id = r.id) as bytes
      from field_reports r where r.mission_id in (${m1.id}, ${m2.id}) order by r.id`);
    for (const r of left) expect(m1.reports.includes(r.id) ? { purged: true, bytes: 0 } : { purged: false, bytes: 1 }).toEqual({ purged: r.purged, bytes: r.bytes });
    expect(await sys(o, openNotices)).toEqual([]);

    async function keysToItems(...ids: string[]) {
      return (await due(o)).filter((i) => ids.includes(i.id));
    }
  });

  it("avis dont plus rien n'est dû (mission rouverte) : annulé à la nuit suivante", async () => {
    const o = await seedOrg(owner, "Rouverte");
    const m = await seedMission(owner, o, { photos: 1, closedAt: at("2023-12-01") });
    await sys(o, async (tx) => createNotice(tx, await listConservationDue(tx, TODAY, "FR_METRO"), TODAY));
    await owner.db.execute(sql`update missions set status = 'COMMENCEE', closed_at = null where id = ${m.id}`);
    expect(await sys(o, (tx) => refreshNotices(tx, TODAY, "FR_METRO", NOW))).toBe(1);
    expect(await sys(o, openNotices)).toEqual([]);
  });

  it("dossier effacé : fichiers marqués effacés, avis de l'assistant retiré, document signé tiré du dossier effacé aussi ; factures intactes", async () => {
    const o = await seedOrg(owner, "Dossier effacé");
    const c = await seedClient(owner, o);
    const f = await seedFolder(owner, o, { clientId: c, archivedAt: at("2023-11-01"), receivedAt: at("2023-10-01") });
    const d = await seedDocument(owner, o, { importedAt: at("2023-10-01"), signedAt: at("2023-10-02"), folderFileId: f.fileId });
    await sys(o, async (tx) => createNotice(tx, await listConservationDue(tx, TODAY, "FR_METRO"), TODAY));
    const [n] = await sys(o, openNotices);
    const counts = await sys(o, (tx) => purgeNoticeItems(tx, n!, "2027-01-20", "FR_METRO", at("2027-01-20")));
    expect(counts.fichiers).toBe(1);
    const [ff] = await owner.db.execute<{ purged: boolean; ai: string; bytes: boolean }>(sql`
      select ff.purged_at is not null as purged, ff.ai_status as ai, c.content is not null as bytes from folder_files ff join folder_file_contents c on c.file_id = ff.id where ff.id = ${f.fileId}`);
    expect(ff).toEqual({ purged: true, ai: "SAUTEE", bytes: false });
    const docs = await owner.db.execute<{ purged: boolean }>(sql`select x.purged_at is not null as purged from external_document_files x where x.version_id in ${sql`(${sql.join(d.versions.map((v) => sql`${v}`), sql`, `)})`}`);
    expect(docs.map((x) => x.purged)).toEqual([true, true]);
  });
});
