import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { acceptQuote } from "./quotes.js";
import { PostgresMediaStore } from "./media-store.js";
import {
  changeStatus,
  createMission,
  getFieldMission,
  getMission,
  insertReport,
  listFieldMissions,
  listMissions,
  listReports,
  purgeReportContent,
  quoteForMission,
  reportMeta,
  setAssignees,
  updateMission,
  type NewReport,
} from "./missions.js";
import { withOrgContext, type Tx } from "./org-context.js";
import { appDb, ownerDb, seedQuoteReadyOrg, seedSignedQuote, type SeededOrg } from "./test-helpers.js";

/* T3.1 (ADR-038) — lecture et écriture des missions et des remontées, sous ADMIN, FIELD et SYSTEM. */
const owner = ownerDb();
const app = appDb();
const store = new PostgresMediaStore();
let A: SeededOrg;
let B: SeededOrg;
let A2: string;

type Role = "ADMIN" | "FIELD" | "SYSTEM";
const as = <T>(o: SeededOrg, role: Role, fn: (tx: Tx) => Promise<T>, userId?: string) =>
  withOrgContext<T>(app.db, { orgId: o.orgId, userId: userId ?? (role === "FIELD" ? o.fieldId : o.adminId), role }, fn);

const jpeg = (n: number) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(n, 7)]);
const sha = (b: Buffer) => createHash("sha256").update(b).digest();
const photo = (missionId: string, authorId: string, bytes: Buffer, id = crypto.randomUUID()): NewReport => ({
  id,
  missionId,
  authorId,
  kind: "PHOTO",
  mime: "image/jpeg",
  byteSize: bytes.length,
  durationMs: null,
  sha256: sha(bytes),
  capturedAt: new Date(),
});
const newMission = (o: SeededOrg, assignees: string[] = []) =>
  as(o, "ADMIN", async (tx) => {
    const r = await createMission(tx, { title: "Salle de bain Martin", place: "12 rue des Lilas", steps: ["Dépose", "Pose"], assignees }, o.adminId);
    if ("error" in r) throw new Error(r.error);
    return r.id;
  });
const contentRows = async (id: string) => Number((await owner.db.execute<{ n: string }>(sql`select count(*)::text as n from field_report_contents where report_id = ${id}`))[0]!.n);

beforeAll(async () => {
  A = await seedQuoteReadyOrg(owner, "MissA");
  B = await seedQuoteReadyOrg(owner, "MissB");
  A2 = (await owner.db.execute<{ id: string }>(sql`insert into users (organization_id, display_name, role) values (${A.orgId}, 'Karim', 'FIELD') returning id`))[0]!.id;
});
afterAll(async () => {
  await owner.close();
  await app.close();
});

describe("missions en base (T3.1)", () => {
  it("création, assignation, lecture par le dirigeant et par le salarié assigné", async () => {
    const id = await newMission(A, [A.fieldId]);
    const m = await as(A, "ADMIN", (tx) => getMission(tx, id));
    expect(m).toMatchObject({ title: "Salle de bain Martin", status: "A_FAIRE", steps: ["Dépose", "Pose"], reportCount: 0 });
    expect(m!.assignees.map((x) => x.id)).toEqual([A.fieldId]);
    expect((await as(A, "ADMIN", (tx) => listMissions(tx, "OPEN"))).map((x) => x.id)).toContain(id);

    const mine = await as(A, "FIELD", (tx) => listFieldMissions(tx, A.fieldId, "Chantier"));
    expect(mine.map((x) => x.id)).toContain(id);
    const f = await as(A, "FIELD", (tx) => getFieldMission(tx, id, A.fieldId, "Chantier"));
    expect(Object.keys(f!).sort()).toEqual(["contactName", "contactPhone", "durationMinutes", "endsOn", "id", "instructions", "label", "myReports", "place", "scheduledOn", "startsAt", "status", "steps", "title"]);
    expect(await as(A, "FIELD", (tx) => getFieldMission(tx, id, A2, "Chantier"), A2)).toBeNull();
    expect(await as(B, "ADMIN", (tx) => getMission(tx, id))).toBeNull();
  });

  it("assigner autre chose qu'un salarié actif de l'entreprise → SALARIE_INVALIDE ; retirer un salarié lui ferme la mission", async () => {
    const id = await newMission(A, [A.fieldId]);
    expect(await as(A, "ADMIN", (tx) => setAssignees(tx, id, [A.adminId], A.adminId))).toEqual({ error: "SALARIE_INVALIDE" });
    expect(await as(A, "ADMIN", (tx) => setAssignees(tx, id, [B.fieldId], A.adminId))).toEqual({ error: "SALARIE_INVALIDE" });
    expect(await as(A, "ADMIN", (tx) => setAssignees(tx, id, [A2], A.adminId))).toEqual({ ok: true });
    expect(await as(A, "FIELD", (tx) => getFieldMission(tx, id, A.fieldId, "Chantier"))).toBeNull();
    const bytes = jpeg(100);
    expect(await as(A, "FIELD", (tx) => insertReport(tx, photo(id, A.fieldId, bytes), bytes, store))).toEqual({ status: "INTROUVABLE" });
  });

  it("statuts : transitions permises, refus des autres, A_FAIRE → TERMINEE pose la date de début ; modifier une mission close → FERMEE", async () => {
    const id = await newMission(A);
    expect(await as(A, "ADMIN", (tx) => changeStatus(tx, id, "TERMINEE", new Date()))).toMatchObject({ status: "TERMINEE" });
    const m = await as(A, "ADMIN", (tx) => getMission(tx, id));
    expect(m!.startedAt).not.toBeNull();
    expect(m!.closedAt).not.toBeNull();
    expect(await as(A, "ADMIN", (tx) => changeStatus(tx, id, "ANNULEE", new Date()))).toEqual({ error: "TRANSITION_INTERDITE" });
    expect(await as(A, "ADMIN", (tx) => updateMission(tx, id, { title: "Autre", steps: [] }, A.adminId))).toEqual({ error: "FERMEE" });
    expect(await as(A, "ADMIN", (tx) => changeStatus(tx, id, "COMMENCEE", new Date()))).toMatchObject({ status: "COMMENCEE" });
    expect((await as(A, "ADMIN", (tx) => getMission(tx, id)))!.closedAt).toBeNull();
    const n = await as(A, "ADMIN", (tx) => updateMission(tx, id, { title: "Autre titre", steps: ["Finitions"] }, A.adminId));
    expect(n).toMatchObject({ title: "Autre titre", steps: ["Finitions"] });
    expect((await as(A, "ADMIN", (tx) => listMissions(tx, "CLOSED"))).map((x) => x.id)).not.toContain(id);
  });

  it("envoi : nouveau → CREE ; même id et même contenu → DEJA_RECU ; autre contenu → CONFLIT ; mission close → FERMEE (dirigeant), invisible (salarié)", async () => {
    const id = await newMission(A, [A.fieldId]);
    const bytes = jpeg(200);
    const r = photo(id, A.fieldId, bytes);
    expect(await as(A, "FIELD", (tx) => insertReport(tx, r, bytes, store))).toMatchObject({ status: "CREE" });
    expect(await as(A, "FIELD", (tx) => insertReport(tx, r, bytes, store))).toMatchObject({ status: "DEJA_RECU" });
    const other = jpeg(300);
    expect(await as(A, "FIELD", (tx) => insertReport(tx, { ...photo(id, A.fieldId, other), id: r.id }, other, store))).toEqual({ status: "CONFLIT" });
    // Même id envoyé par un collègue : invisible pour lui, refusé quand même.
    await as(A, "ADMIN", (tx) => setAssignees(tx, id, [A.fieldId, A2], A.adminId));
    expect(await as(A, "FIELD", (tx) => insertReport(tx, { ...r, authorId: A2 }, bytes, store), A2)).toEqual({ status: "CONFLIT" });
    expect(await contentRows(r.id)).toBe(1);

    const f = await as(A, "FIELD", (tx) => getFieldMission(tx, id, A.fieldId, "Chantier"));
    expect(f!.myReports.map((x) => x.id)).toEqual([r.id]);
    const f2 = await as(A, "FIELD", (tx) => getFieldMission(tx, id, A2, "Chantier"), A2);
    expect(f2!.myReports).toEqual([]);

    await as(A, "ADMIN", (tx) => changeStatus(tx, id, "ANNULEE", new Date()));
    const late = jpeg(50);
    expect(await as(A, "FIELD", (tx) => insertReport(tx, photo(id, A.fieldId, late), late, store))).toEqual({ status: "INTROUVABLE" });
    expect(await as(A, "ADMIN", (tx) => insertReport(tx, photo(id, A.adminId, late), late, store))).toEqual({ status: "FERMEE" });
  });

  it("le dirigeant envoie aussi (sans assignation) ; il voit le fil avec l'auteur et relit les octets", async () => {
    const id = await newMission(A, [A.fieldId]);
    const a = jpeg(10);
    const b = jpeg(20);
    const ra = photo(id, A.fieldId, a);
    const rb = photo(id, A.adminId, b);
    await as(A, "FIELD", (tx) => insertReport(tx, ra, a, store));
    expect(await as(A, "ADMIN", (tx) => insertReport(tx, rb, b, store))).toMatchObject({ status: "CREE" });
    const list = await as(A, "ADMIN", (tx) => listReports(tx, id));
    expect(list.map((x) => x.authorName).sort()).toEqual(["Dirigeant MissA", "Salarié MissA"]);
    expect(await as(A, "ADMIN", (tx) => reportMeta(tx, id, ra.id))).toMatchObject({ mime: "image/jpeg", purgedAt: null });
    expect(await as(A, "ADMIN", (tx) => store.get(tx, ra.id))).toEqual(a);
    expect(await as(B, "ADMIN", (tx) => reportMeta(tx, id, ra.id))).toBeNull();
    expect((await as(A, "ADMIN", (tx) => getMission(tx, id)))!.reportCount).toBe(2);
  });

  it("purge : ligne gardée, date posée, octets effacés ; une 2e purge ne change rien", async () => {
    const id = await newMission(A, [A.fieldId]);
    const bytes = jpeg(40);
    const r = photo(id, A.fieldId, bytes);
    await as(A, "FIELD", (tx) => insertReport(tx, r, bytes, store));
    const now = new Date("2027-01-01T00:00:00Z");
    expect(await as(A, "SYSTEM", (tx) => purgeReportContent(tx, r.id, now, store))).toBe(true);
    expect(await contentRows(r.id)).toBe(0);
    const meta = await as(A, "ADMIN", (tx) => reportMeta(tx, id, r.id));
    expect(meta!.purgedAt).toEqual(now.toISOString());
    expect(await as(A, "SYSTEM", (tx) => purgeReportContent(tx, r.id, new Date(), store))).toBe(false);
    expect((await as(A, "ADMIN", (tx) => reportMeta(tx, id, r.id)))!.purgedAt).toEqual(now.toISOString());
    const f = await as(A, "FIELD", (tx) => getFieldMission(tx, id, A.fieldId, "Chantier"));
    expect(f!.myReports[0]!.purged).toBe(true);
  });

  it("mission close : le salarié assigné ne la lit plus, ni par l'API ni en SQL direct", async () => {
    const id = await newMission(A, [A.fieldId]);
    await as(A, "ADMIN", (tx) => changeStatus(tx, id, "ANNULEE", new Date()));
    expect(await as(A, "FIELD", (tx) => getFieldMission(tx, id, A.fieldId, "Chantier"))).toBeNull();
    const raw = await as(A, "FIELD", (tx) => tx.execute(sql`select id from missions where id = ${id}`));
    expect(raw.length).toBe(0);
    expect(await as(A, "ADMIN", (tx) => getMission(tx, id))).not.toBeNull();
  });

  it("purge irréversible en base : aucun octet ne peut revenir après la purge ; contenu plafonné à 3 Mo", async () => {
    const id = await newMission(A, [A.fieldId]);
    const bytes = jpeg(40);
    const r = photo(id, A.fieldId, bytes);
    await as(A, "FIELD", (tx) => insertReport(tx, r, bytes, store));
    await as(A, "SYSTEM", (tx) => purgeReportContent(tx, r.id, new Date(), store));
    const reinsert = (role: Role) =>
      as(A, role, (tx) => tx.execute(sql`insert into field_report_contents (report_id, organization_id, content) values (${r.id}, ${A.orgId}, ${Buffer.alloc(10, 1)})`));
    await expect(reinsert("FIELD")).rejects.toThrow();
    await expect(reinsert("SYSTEM")).rejects.toThrow();
    expect(await contentRows(r.id)).toBe(0);
    const big = Buffer.alloc(3 * 1024 * 1024 + 1, 7);
    const rb = { ...photo(id, A.adminId, big), mime: "audio/webm", kind: "VOCAL" as const, durationMs: 1000 };
    await expect(as(A, "ADMIN", (tx) => insertReport(tx, rb, big, store))).rejects.toThrow();
  });

  it("lien vers un devis : seulement un devis accepté de l'entreprise", async () => {
    const q = await seedSignedQuote(app, A);
    const input = { title: "Pose", steps: [], assignees: [], quoteId: q.quoteId };
    expect(await as(A, "ADMIN", (tx) => createMission(tx, input, A.adminId))).toEqual({ error: "LIEN_INVALIDE" });
    const id = await newMission(A);
    expect(await as(A, "ADMIN", (tx) => updateMission(tx, id, input, A.adminId))).toEqual({ error: "LIEN_INVALIDE" });
    await as(A, "ADMIN", (tx) => acceptQuote(tx, q.quoteId));
    expect(await as(A, "ADMIN", (tx) => createMission(tx, input, A.adminId))).toHaveProperty("id");
  });

  it("devis : seul un devis accepté prérempli une mission, sans aucun prix", async () => {
    const q = await seedSignedQuote(app, A);
    expect(await as(A, "ADMIN", (tx) => quoteForMission(tx, q.quoteId))).toBeNull();
    await as(A, "ADMIN", (tx) => acceptQuote(tx, q.quoteId));
    const d = await as(A, "ADMIN", (tx) => quoteForMission(tx, q.quoteId));
    expect(d).toMatchObject({ quote: { id: q.quoteId, number: q.number, lines: [{ label: "Radiateur 1500 W" }] }, client: { name: "Mme Payet", city: "Saint-Pierre" } });
    expect(JSON.stringify(d)).not.toMatch(/Cents|18900|qty/i);
    expect(await as(B, "ADMIN", (tx) => quoteForMission(tx, q.quoteId))).toBeNull();
  });

  it("frontière : seul le module de rangement touche aux octets des remontées", () => {
    const root = join(__dirname, "../../..");
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        if (["node_modules", "dist", ".git", ".superpowers", "migrations", "docs"].includes(name)) continue;
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) && !/test-support\.ts$/.test(name)) {
          if (/field_report_contents|fieldReportContents/.test(readFileSync(p, "utf8"))) hits.push(relative(root, p));
        }
      }
    };
    walk(join(root, "apps"));
    walk(join(root, "packages"));
    expect(hits.sort()).toEqual(["packages/db/src/media-store.ts", "packages/db/src/schema/missions.ts"]);
  });
});
