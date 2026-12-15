import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appDb, ownerDb, seedIssuedInvoice, type SeededOrg } from "@timbak/db/testing";
import { organizationTaxSettings, PostgresFolderStore, type FolderStore, type Tx } from "@timbak/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { outgoingServer, readyOrg, req, type OutT } from "../einvoice/outgoing-test-support.js";
import { pdfTexts } from "../pdf/pdf-text.test-helper.js";
import { exportLock } from "./exports.js";

/*
 * Classeur (ADR-043) — « Pour mon comptable » : ZIP du mois ou de l'année, dirigeant seul, une entreprise ne reçoit que
 * ses pièces ; empreinte fausse = pièce absente + signalée ; trop gros = refus avant tout octet ; un export à la fois.
 */
const app = appDb();
const owner = ownerDb();
afterAll(async () => {
  await app.close();
  await owner.close();
});

async function setup(o: { maxBytes?: number; store?: FolderStore } = {}) {
  const t = outgoingServer(app.db, undefined, { ...(o.maxBytes === undefined ? {} : { exportMaxBytes: o.maxBytes }), ...(o.store ? { exportStore: o.store } : {}) });
  const a = await readyOrg(t, owner, { connect: false });
  const org: SeededOrg = { orgId: a.orgId, adminId: a.userId, fieldId: "" };
  t.clock.now = new Date("2027-01-10T08:00:00Z");
  return { t, token: a.token, org };
}
function list(zip: Buffer): string[] {
  const dir = mkdtempSync(join(tmpdir(), "compta-"));
  writeFileSync(join(dir, "a.zip"), zip);
  expect(execFileSync("unzip", ["-t", join(dir, "a.zip")]).toString()).toMatch(/No errors detected/);
  return execFileSync("unzip", ["-Z1", join(dir, "a.zip")]).toString().trim().split("\n");
}
function entry(zip: Buffer, name: string): Buffer {
  const dir = mkdtempSync(join(tmpdir(), "compta-"));
  writeFileSync(join(dir, "a.zip"), zip);
  return execFileSync("unzip", ["-p", join(dir, "a.zip"), name]);
}
async function received(org: SeededOrg, o: { issueDate: string | null; seller: string; state?: string; currency?: string; withFile?: boolean }) {
  const [r] = await owner.db.execute<{ id: string }>(sql`insert into received_invoices (organization_id, platform_invoice_id, received_at, is_credit_note, seller_name, number, issue_date, currency, total_ht_cents, total_vat_cents, total_ttc_cents, amounts_to_check, state, state_changed_at)
    values (${org.orgId}, ${Math.floor(Math.random() * 1e12)}, '2026-12-20T08:00:00Z', false, ${o.seller}, 'FA/123', ${o.issueDate}, ${o.currency ?? "EUR"}, 10000, 2000, 12000, false, ${o.state ?? "A_REGARDER"}, now()) returning id`);
  if (o.withFile !== false) {
    const pdf = Buffer.from(`%PDF-1.7 achat ${o.seller}`);
    await owner.db.execute(sql`insert into received_invoice_files (organization_id, invoice_id, kind, content, media_type, sha256)
      values (${org.orgId}, ${r!.id}, 'ORIGINAL', ${pdf}, 'application/pdf', ${createHash("sha256").update(pdf).digest("hex")})`);
  }
  return r!.id;
}
const zipOf = (t: OutT, token: string, q: string) => t.server.inject({ method: "GET", url: `/exports/accountant.zip?${q}`, headers: { authorization: `Bearer ${token}` } });

describe("export pour le comptable", () => {
  it("ZIP du mois (micro) : lisez-moi, ventes, achats, livre de l'année ; brouillon absent ; tableurs protégés", async () => {
    const { t, token, org } = await setup();
    const inv = await seedIssuedInvoice(app, org, { issuedOn: "2026-12-05" });
    await seedIssuedInvoice(app, org, { issuedOn: "2026-11-05" });
    await owner.db.execute(sql`insert into invoices (organization_id, kind, client_id, payment_days, created_by) values (${org.orgId}, 'FACTURE', ${inv.clientId}, 30, ${org.adminId})`);
    await received(org, { issueDate: "2026-12-03", seller: "=Point P" });
    await received(org, { issueDate: null, seller: "Sans Date" });
    await received(org, { issueDate: "2026-12-04", seller: "Refusée SA", state: "REFUSEE" });
    await received(org, { issueDate: "2026-12-06", seller: "Acme Ltd", currency: "USD", withFile: false });

    const r = await zipOf(t, token, "month=2026-12");
    expect(r.statusCode).toBe(200);
    expect(r.headers["content-type"]).toBe("application/zip");
    expect(r.headers["cache-control"]).toContain("no-store");
    expect(r.headers["x-content-type-options"]).toBe("nosniff");
    expect(r.headers["content-disposition"]).toContain("Timbak - PLOMBERIE DU LAGON - 2026-12.zip");
    const names = list(r.rawPayload);
    expect(names).toEqual([
      "Lisez-moi.pdf",
      `Ventes/${inv.number}.pdf`,
      "Ventes/Ventes.csv",
      "Achats/2026-12-03 - =Point P - FA_123.pdf",
      "Achats/2026-12-20 - Sans Date - FA_123.pdf",
      "Achats/Achats.csv",
      "Livre des recettes 2026.pdf",
      "Livre des recettes 2026.csv",
    ]);
    const ventes = entry(r.rawPayload, "Ventes/Ventes.csv").toString("utf8");
    expect(ventes).toContain(`${inv.number};Facture;05/12/2026;Mme Payet;90,00;18,00;108,00;Oui`);
    expect(ventes.split("\r\n").filter((l) => l.startsWith("F-"))).toHaveLength(1);
    const achats = entry(r.rawPayload, "Achats/Achats.csv").toString("utf8");
    expect(achats).toContain("'=Point P");
    expect(achats).toContain("Acme Ltd;FA/123;Facture;;;;120,00 USD;Non");
    expect(achats).not.toContain("Refusée SA");
    const readme = pdfTexts(entry(r.rawPayload, "Lisez-moi.pdf")).join(" ");
    expect(readme).toContain("Décembre 2026");
    expect(readme).toContain("Acme Ltd");
    expect(readme).toContain("non joints");
  });

  it("empreinte qui ne correspond plus : facture absente du ZIP et signalée dans le lisez-moi", async () => {
    const { t, token, org } = await setup();
    const inv = await seedIssuedInvoice(app, org, { issuedOn: "2026-12-05", sha256: "0".repeat(64) });
    const r = await zipOf(t, token, "month=2026-12");
    const names = list(r.rawPayload);
    expect(names).not.toContain(`Ventes/${inv.number}.pdf`);
    expect(pdfTexts(entry(r.rawPayload, "Lisez-moi.pdf")).join(" ")).toContain(inv.number);
    // Le tableur garde la vente (montants de la base) : le total remis au comptable reste juste (revue Fable I2).
    expect(entry(r.rawPayload, "Ventes/Ventes.csv").toString("utf8")).toContain(`${inv.number};Facture;05/12/2026;Mme Payet;90,00;18,00;108,00;Non`);
  });

  it("ZIP de l'année, entreprise non micro : 4 analyses trimestrielles ; dossiers seulement si demandés", async () => {
    const { t, token, org } = await setup();
    const [cur] = await owner.db.select().from(organizationTaxSettings).where(eq(organizationTaxSettings.organizationId, org.orgId));
    await owner.db.insert(organizationTaxSettings).values({ ...cur!, id: undefined, isMicro: false, microActivity: null, cfpCategory: null, vlOption: null, declarationPeriod: null, chargesVat: "YES", confirmedAt: new Date(Date.now() + 1000) });
    const inv = await seedIssuedInvoice(app, org, { issuedOn: "2026-05-05" });
    const f = (await req(t, "POST", "/folders", token, { clientId: inv.clientId, listIds: [] })).json();
    expect(f.id).toBeTruthy();
    const without = list((await zipOf(t, token, "year=2026")).rawPayload);
    const keys = ["T1", "T2", "T3", "T4"];
    expect(without.filter((n) => n.startsWith("Analyse d'activité"))).toEqual([...keys.map((k) => `Analyse d'activité 2026-${k}.pdf`), ...keys.map((k) => `Analyse d'activité 2026-${k}.csv`)]);
    expect(without.some((n) => n.startsWith("Livre des recettes"))).toBe(false);
    expect(without.some((n) => n.startsWith("Dossiers/"))).toBe(false);
    const piece = (await req(t, "POST", `/folders/${f.id}/pieces`, token, { label: "RIB", instructions: "", accept: "LES_DEUX", checks: ["LISIBLE"] })).json();
    const jpg = Buffer.from([0xff, 0xd8, 0xff, 1, 2, 0xff, 0xd9]);
    const [ff] = await owner.db.execute<{ id: string }>(sql`insert into folder_files (organization_id, piece_id, seq, source, mime, byte_size, sha256, received_at)
      values (${org.orgId}, ${piece.id}, 1, 'DIRIGEANT', 'image/jpeg', ${jpg.length}, ${createHash("sha256").update(jpg).digest("hex")}, '2026-06-01T08:00:00Z') returning id`);
    await owner.db.execute(sql`insert into folder_file_contents (file_id, organization_id, content) values (${ff!.id}, ${org.orgId}, ${jpg})`);
    const withF = (await zipOf(t, token, "year=2026&folders=1")).rawPayload;
    const dir = list(withF).filter((n) => n.startsWith("Dossiers/"));
    expect(dir).toHaveLength(1);
    expect(entry(withF, dir[0]!).equals(jpg)).toBe(true);
  });

  it("période vide : seulement le lisez-moi ; période invalide : 400", async () => {
    const { t, token } = await setup();
    expect(list((await zipOf(t, token, "month=2026-02")).rawPayload)).toEqual(["Lisez-moi.pdf"]);
    for (const q of ["", "month=2026-13", "year=26", "month=2026-02&year=2026", "month=2026-02&folders=oui"]) expect({ q, s: (await zipOf(t, token, q)).statusCode }).toEqual({ q, s: 400 });
  });

  it("trop gros : 413 avant tout octet ; verrou libéré", async () => {
    const { t, token, org } = await setup({ maxBytes: 1000 });
    await seedIssuedInvoice(app, org, { issuedOn: "2026-12-05", pdf: Buffer.from("%PDF-1.7 ".padEnd(5000, "x")) });
    const r = await zipOf(t, token, "month=2026-12");
    expect(r.statusCode).toBe(413);
    expect(r.json()).toEqual({ error: "TROP_GROS" });
    expect(exportLock.acquire(org.orgId)).toBe(true);
    exportLock.release(org.orgId);
  });

  it("un export déjà en cours pour l'entreprise : 429 ; libéré même si le client coupe la connexion", async () => {
    const { t, token, org } = await setup();
    expect(exportLock.acquire(org.orgId)).toBe(true);
    expect((await zipOf(t, token, "month=2026-12")).statusCode).toBe(429);
    exportLock.release(org.orgId);
    await seedIssuedInvoice(app, org, { issuedOn: "2026-12-05" });
    await t.server.inject({ method: "GET", url: "/exports/accountant.zip?month=2026-12", headers: { authorization: `Bearer ${token}` }, simulate: { end: true, split: false, error: false, close: true } }).catch(() => null);
    await new Promise((r) => setTimeout(r, 50));
    expect(exportLock.acquire(org.orgId)).toBe(true);
    exportLock.release(org.orgId);
  });

  it("client qui coupe en plein téléchargement : lecture arrêtée, verrou libéré (revue Fable I3)", async () => {
    const reads: string[] = [];
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    // Lecture lente des fichiers de dossiers : la 1re attend que le client ait coupé.
    const store = new (class extends PostgresFolderStore {
      override async get(tx: Tx, id: string) {
        reads.push(id);
        if (reads.length === 1) await gate;
        return super.get(tx, id);
      }
    })();
    const { t, token, org } = await setup({ store });
    const inv = await seedIssuedInvoice(app, org, { issuedOn: "2026-05-05" });
    const f = (await req(t, "POST", "/folders", token, { clientId: inv.clientId, listIds: [] })).json();
    const piece = (await req(t, "POST", `/folders/${f.id}/pieces`, token, { label: "RIB", instructions: "", accept: "LES_DEUX", checks: ["LISIBLE"] })).json();
    for (let seq = 1; seq <= 3; seq++) {
      const jpg = Buffer.from([0xff, 0xd8, 0xff, seq, 0xff, 0xd9]);
      const [ff] = await owner.db.execute<{ id: string }>(sql`insert into folder_files (organization_id, piece_id, seq, source, mime, byte_size, sha256, received_at)
        values (${org.orgId}, ${piece.id}, ${seq}, 'DIRIGEANT', 'image/jpeg', ${jpg.length}, ${createHash("sha256").update(jpg).digest("hex")}, '2026-06-01T08:00:00Z') returning id`);
      await owner.db.execute(sql`insert into folder_file_contents (file_id, organization_id, content) values (${ff!.id}, ${org.orgId}, ${jpg})`);
    }
    const address = await t.server.listen({ port: 0, host: "127.0.0.1" });
    try {
      const ctl = new AbortController();
      const res = await fetch(`${address}/exports/accountant.zip?year=2026&folders=1`, { headers: { authorization: `Bearer ${token}` }, signal: ctl.signal });
      expect(res.status).toBe(200);
      const reader = res.body!.getReader();
      // Le client lit (contre-pression) jusqu'à ce que l'écriture atteigne le 1er fichier de dossier.
      for (let i = 0; i < 200 && reads.length === 0; i++) await Promise.race([reader.read(), new Promise((r) => setTimeout(r, 20))]);
      expect(reads).toHaveLength(1);
      ctl.abort(); // le client ferme la connexion pendant la lecture du 1er fichier
      await new Promise((r) => setTimeout(r, 100));
      release();
      for (let i = 0; i < 100 && !exportLock.acquire(org.orgId); i++) await new Promise((r) => setTimeout(r, 20));
      exportLock.release(org.orgId);
      expect(reads).toHaveLength(1); // les 2 autres fichiers ne sont jamais lus
      expect(exportLock.acquire(org.orgId)).toBe(true);
      exportLock.release(org.orgId);
    } finally {
      release();
      t.server.server.closeAllConnections(); // connexions gardées ouvertes par fetch
      await t.server.close();
    }
  });

  it("facture émise pendant l'export : absente du fichier, jamais à moitié (instantané, revue Fable I3)", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    let started: () => void = () => {};
    const reading = new Promise<void>((r) => (started = r));
    const store = new (class extends PostgresFolderStore {
      override async get(tx: Tx, id: string) {
        started();
        await gate;
        return super.get(tx, id);
      }
    })();
    const { t, token, org } = await setup({ store });
    const first = await seedIssuedInvoice(app, org, { issuedOn: "2026-12-05" });
    const f = (await req(t, "POST", "/folders", token, { clientId: first.clientId, listIds: [] })).json();
    const piece = (await req(t, "POST", `/folders/${f.id}/pieces`, token, { label: "RIB", instructions: "", accept: "LES_DEUX", checks: ["LISIBLE"] })).json();
    const jpg = Buffer.from([0xff, 0xd8, 0xff, 1, 0xff, 0xd9]);
    const [ff] = await owner.db.execute<{ id: string }>(sql`insert into folder_files (organization_id, piece_id, seq, source, mime, byte_size, sha256, received_at)
      values (${org.orgId}, ${piece.id}, 1, 'DIRIGEANT', 'image/jpeg', ${jpg.length}, ${createHash("sha256").update(jpg).digest("hex")}, '2026-12-01T08:00:00Z') returning id`);
    await owner.db.execute(sql`insert into folder_file_contents (file_id, organization_id, content) values (${ff!.id}, ${org.orgId}, ${jpg})`);
    const pending = zipOf(t, token, "month=2026-12&folders=1");
    await reading; // l'export écrit déjà le ZIP
    const during = await seedIssuedInvoice(app, org, { issuedOn: "2026-12-06" });
    release();
    const zip = (await pending).rawPayload;
    const names = list(zip);
    expect(names).toContain(`Ventes/${first.number}.pdf`);
    expect(names).not.toContain(`Ventes/${during.number}.pdf`);
    expect(entry(zip, "Ventes/Ventes.csv").toString("utf8")).not.toContain(during.number);
  });

  it("salarié : 403 ; autre entreprise : aucune pièce de la première", async () => {
    const { t, token, org } = await setup();
    const inv = await seedIssuedInvoice(app, org, { issuedOn: "2026-12-05" });
    const code = (await req(t, "POST", "/team/field-users", token, { displayName: "Léa" })).json().code as string;
    const field = (await t.server.inject({ method: "POST", url: "/auth/pair", payload: { code } })).json().token as string;
    expect((await zipOf(t, field, "month=2026-12")).statusCode).toBe(403);
    const other = await readyOrg(t, owner, { connect: false });
    const names = list((await zipOf(t, other.token, "month=2026-12")).rawPayload);
    expect(names).toEqual(["Lisez-moi.pdf"]);
    expect(names.join()).not.toContain(inv.number);
  });
});
