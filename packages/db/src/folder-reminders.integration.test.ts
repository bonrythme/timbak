import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prepareFolderReminders } from "./folder-reminders.js";
import { addPiece, archiveFolder, openFolder, removePiece, revokeFolderLink } from "./folders.js";
import { withOrgContext, type ContextRole } from "./org-context.js";
import { rejectPendingAction } from "./pending-actions.js";
import { appDb, ownerDb, seedOrg, type SeededOrg } from "./test-helpers.js";

/* T3.3 PR 2b, tâche 10 (ADR-042) — relances J+3 / J+7 des dossiers incomplets, préparées seulement (niveau 2). */
const owner = ownerDb();
const app = appDb();
let A: SeededOrg;

const as = <T>(o: SeededOrg, role: ContextRole, fn: Parameters<typeof withOrgContext<T>>[2]) =>
  withOrgContext(app.db, { orgId: o.orgId, ...(role === "SYSTEM" ? {} : { userId: o.adminId }), role }, fn);

async function folder(o: SeededOrg, opts: { sharedOn: string; email?: string | null; link?: boolean }): Promise<{ folderId: string; pieceId: string }> {
  const email = opts.email === undefined ? "payet@example.fr" : opts.email;
  const [c] = await owner.db.execute<{ id: string }>(sql`insert into clients (organization_id, name, email, created_by) values (${o.orgId}, 'Mme Payet', ${email}, ${o.adminId}) returning id`);
  const r = await as(o, "ADMIN", (tx) => openFolder(tx, { clientId: c!.id, listIds: [], title: "Dossier aide", by: o.adminId, now: new Date() }));
  if ("error" in r) throw new Error(r.error);
  const p = await as(o, "ADMIN", (tx) => addPiece(tx, r.id, { label: "Avis d'imposition", instructions: "", accept: "LES_DEUX", checks: ["LISIBLE"] }));
  if ("error" in p) throw new Error(p.error);
  if (opts.link !== false)
    await owner.db.execute(sql`insert into folder_links (organization_id, folder_id, token_sha256, key_version, expires_at, created_by)
      values (${o.orgId}, ${r.id}, ${createHash("sha256").update(crypto.randomUUID()).digest("hex")}, 1, now() + interval '30 days', ${o.adminId})`);
  // Midi à Paris le jour du premier partage.
  await owner.db.execute(sql`update folders set first_link_shared_at = ${opts.sharedOn + "T10:00:00Z"}::timestamptz where id = ${r.id}`);
  return { folderId: r.id, pieceId: p.id };
}

const run = (today: string) => as(A, "SYSTEM", (tx) => prepareFolderReminders(tx, today, "FR_METRO", new Date()));
async function reminders(folderId: string) {
  return owner.db.execute<{ id: string; status: string; step: number; variant: string; to: string }>(sql`
    select id, status, (payload->>'step')::int as step, payload->>'variant' as variant, payload->>'to' as to
    from pending_actions where kind = 'DEPOT_EMAIL' and payload->>'folderId' = ${folderId} order by created_at`);
}

beforeAll(async () => {
  A = await seedOrg(owner, "RelDos");
});
afterAll(async () => {
  await owner.close();
  await app.close();
});

describe("relances des dossiers incomplets (T3.3 tâche 10)", () => {
  it("J+3 : une relance à valider, variante RELANCE, étape 1, vers l'email du client ; rien avant J+3", async () => {
    const f = await folder(A, { sharedOn: "2026-03-02" });
    await run("2026-03-04");
    expect(await reminders(f.folderId)).toHaveLength(0);
    await run("2026-03-05");
    const r = await reminders(f.folderId);
    expect(r).toEqual([expect.objectContaining({ status: "PENDING_APPROVAL", step: 1, variant: "RELANCE", to: "payet@example.fr" })]);
  });

  it("passage rejoué : pas de doublon", async () => {
    const f = await folder(A, { sharedOn: "2026-03-02" });
    await run("2026-03-05");
    await run("2026-03-05");
    await run("2026-03-06");
    expect(await reminders(f.folderId)).toHaveLength(1);
  });

  it("dossier complet (aucune pièce à déposer ou à refaire) : rien", async () => {
    const f = await folder(A, { sharedOn: "2026-03-02" });
    await owner.db.execute(sql`update folder_pieces set status = 'RETIREE' where id = ${f.pieceId}`);
    await run("2026-03-05");
    expect(await reminders(f.folderId)).toHaveLength(0);
  });

  it("client sans email, dossier rangé ou sans lien actif : rien", async () => {
    const noMail = await folder(A, { sharedOn: "2026-03-02", email: null });
    const noLink = await folder(A, { sharedOn: "2026-03-02", link: false });
    const archived = await folder(A, { sharedOn: "2026-03-02" });
    await owner.db.execute(sql`update folders set archived_at = now() where id = ${archived.folderId}`);
    const expired = await folder(A, { sharedOn: "2026-03-02" });
    await owner.db.execute(sql`update folder_links set expires_at = now() - interval '1 minute' where folder_id = ${expired.folderId}`);
    await run("2026-03-05");
    for (const f of [noMail, noLink, archived, expired]) expect(await reminders(f.folderId)).toHaveLength(0);
  });

  it("« Ignorer » consomme l'étape : pas de nouvelle relance J+3, la relance J+7 viendra", async () => {
    const f = await folder(A, { sharedOn: "2026-03-02" });
    await run("2026-03-05");
    const [first] = await reminders(f.folderId);
    const r = await as(A, "ADMIN", (tx) => rejectPendingAction(tx, { id: first!.id, userId: A.adminId }));
    expect(r).toEqual({ ok: true });
    await run("2026-03-06");
    expect((await reminders(f.folderId)).filter((x) => x.status === "PENDING_APPROVAL")).toHaveLength(0);
    await run("2026-03-09");
    expect((await reminders(f.folderId)).filter((x) => x.status === "PENDING_APPROVAL").map((x) => x.step)).toEqual([2]);
  });

  it("J+9 sans J+3 fait : seulement la relance J+7", async () => {
    const f = await folder(A, { sharedOn: "2026-03-02" });
    await run("2026-03-11");
    expect((await reminders(f.folderId)).map((x) => x.step)).toEqual([2]);
  });

  it("J+7 alors que J+3 attend encore : la relance J+3 est remplacée par la J+7", async () => {
    const f = await folder(A, { sharedOn: "2026-03-02" });
    await run("2026-03-05");
    await run("2026-03-09");
    const r = await reminders(f.folderId);
    expect(r.filter((x) => x.status === "PENDING_APPROVAL").map((x) => x.step)).toEqual([2]);
    await run("2026-03-10");
    expect((await reminders(f.folderId)).filter((x) => x.status === "PENDING_APPROVAL")).toHaveLength(1);
  });

  it("une relance du dirigeant (lien renvoyé à la main) ne bloque pas la relance automatique", async () => {
    const f = await folder(A, { sharedOn: "2026-03-02" });
    await owner.db.execute(sql`insert into pending_actions (organization_id, kind, payload, payload_sha256, status, source)
      select organization_id, 'DEPOT_EMAIL', jsonb_build_object('folderId', ${f.folderId}::text, 'variant', 'LIEN'), repeat('a', 64), 'PENDING_APPROVAL', 'dirigeant'
      from folders where id = ${f.folderId}`);
    await run("2026-03-05");
    expect((await reminders(f.folderId)).filter((x) => x.variant === "RELANCE")).toHaveLength(1);
  });

  it("connexion qui passe outre l'isolation (script local) : seuls les dossiers de l'entreprise en cours sont relancés", async () => {
    const B = await seedOrg(owner, "RelDosB");
    const fa = await folder(A, { sharedOn: "2026-05-04" });
    const fb = await folder(B, { sharedOn: "2026-05-04" });
    await withOrgContext(owner.db, { orgId: A.orgId, role: "SYSTEM" }, (tx) => prepareFolderReminders(tx, "2026-05-07", "FR_METRO", new Date()));
    expect(await reminders(fa.folderId)).toHaveLength(1);
    expect(await reminders(fb.folderId)).toHaveLength(0);
  });

  it("relecture Fable : relance en attente devenue fausse (pièces changées, lien coupé, dossier rangé) → retirée ; le passage suivant la refait juste", async () => {
    const f = await folder(A, { sharedOn: "2026-06-01" });
    const p2 = await as(A, "ADMIN", (tx) => addPiece(tx, f.folderId, { label: "RIB", instructions: "", accept: "LES_DEUX", checks: ["LISIBLE"] }));
    if ("error" in p2) throw new Error(p2.error);
    await run("2026-06-04");
    expect((await reminders(f.folderId)).map((x) => x.status)).toEqual(["PENDING_APPROVAL"]);
    expect((await as(A, "ADMIN", (tx) => removePiece(tx, p2.id)))).toEqual({ ok: true });
    expect((await reminders(f.folderId)).map((x) => x.status)).toEqual(["REJECTED"]);
    await run("2026-06-04");
    const [, again] = await reminders(f.folderId);
    expect(again).toMatchObject({ status: "PENDING_APPROVAL", step: 1 });
    const [pl] = await owner.db.execute<{ ids: string[] }>(sql`select payload->'pieceIds' as ids from pending_actions where id = ${again!.id}`);
    expect(pl!.ids).toEqual([f.pieceId]);
    await as(A, "ADMIN", (tx) => revokeFolderLink(tx, f.folderId, new Date()));
    expect((await reminders(f.folderId)).filter((x) => x.status === "PENDING_APPROVAL")).toHaveLength(0);

    const g = await folder(A, { sharedOn: "2026-06-01" });
    await run("2026-06-04");
    await as(A, "ADMIN", (tx) => archiveFolder(tx, g.folderId, new Date()));
    expect((await reminders(g.folderId)).map((x) => x.status)).toEqual(["REJECTED"]);
  });

  it("La Réunion : J+3 compté en dates locales (partagé à 22:00 UTC = le lendemain à La Réunion)", async () => {
    const f = await folder(A, { sharedOn: "2026-07-01" });
    await owner.db.execute(sql`update folders set first_link_shared_at = '2026-07-01T22:00:00Z' where id = ${f.folderId}`);
    const runRe = (today: string) => as(A, "SYSTEM", (tx) => prepareFolderReminders(tx, today, "REUNION", new Date()));
    await runRe("2026-07-04");
    expect(await reminders(f.folderId)).toHaveLength(0);
    await runRe("2026-07-05");
    expect((await reminders(f.folderId)).map((x) => x.step)).toEqual([1]);
  });

  it("client archivé (Classeur, ADR-043) : son dossier ouvert est toujours relancé", async () => {
    const f = await folder(A, { sharedOn: "2026-08-03" });
    await owner.db.execute(sql`update clients set archived_at = now() where id = (select client_id from folders where id = ${f.folderId})`);
    await run("2026-08-06");
    expect((await reminders(f.folderId)).map((x) => x.step)).toEqual([1]);
  });
});
