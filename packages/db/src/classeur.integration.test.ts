import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseSearchQuery } from "@timbak/shared";
import { exportFolderIds, exportPurchases, exportSales, readExportFile } from "./accountant-export.js";
import { clientOverview, clientSummaries, searchAll } from "./classeur.js";
import { openFolder } from "./folders.js";
import { recordPayment } from "./invoice-payments.js";
import { withOrgContext } from "./org-context.js";
import { setClientArchived } from "./quotes.js";
import { appDb, ownerDb, seedIssuedInvoice, seedQuoteReadyOrg, type SeededOrg } from "./test-helpers.js";

/*
 * Classeur (ADR-043) — fiche client, résumé « Mes clients », recherche globale : lecture seule, une entreprise ne voit
 * jamais les pièces d'une autre (RLS, et filtre explicite prouvé sous superutilisateur).
 */
const owner = ownerDb();
const app = appDb();
let A: SeededOrg;
let B: SeededOrg;
let payet: { invoiceId: string; clientId: string; number: string };
const as = <T>(o: SeededOrg, fn: Parameters<typeof withOrgContext<T>>[2]) => withOrgContext<T>(app.db, { orgId: o.orgId, userId: o.adminId, role: "ADMIN" }, fn);
const TODAY = "2026-12-15";

async function client(o: SeededOrg, name: string): Promise<string> {
  const [c] = await owner.db.execute<{ id: string }>(sql`insert into clients (organization_id, name, created_by) values (${o.orgId}, ${name}, ${o.adminId}) returning id`);
  return c!.id;
}

beforeAll(async () => {
  A = await seedQuoteReadyOrg(owner, "ClasA");
  B = await seedQuoteReadyOrg(owner, "ClasB");
  payet = await seedIssuedInvoice(app, A, { issuedOn: "2026-11-02", dueOn: "2026-12-02" });
  const paid = await as(A, (tx) => recordPayment(tx, payet.invoiceId, { paidOn: "2026-11-20", method: "VIREMENT", amountCents: 2_000 }, A.adminId));
  if ("error" in paid) throw new Error(paid.error);
  // Brouillon de facture (sans numéro), mission, dossier et document signé du même client.
  await as(A, (tx) => tx.execute(sql`insert into invoices (organization_id, kind, client_id, payment_days, created_by) values (${A.orgId}, 'FACTURE', ${payet.clientId}, 30, ${A.adminId})`));
  await owner.db.execute(sql`insert into missions (organization_id, title, client_id, scheduled_on, created_by) values (${A.orgId}, 'Pose radiateur', ${payet.clientId}, '2026-12-03', ${A.adminId})`);
  const f = await as(A, (tx) => openFolder(tx, { clientId: payet.clientId, listIds: [], title: "Dossier de pose", by: A.adminId, now: new Date("2026-12-01T08:00:00Z") }));
  if ("error" in f) throw new Error(f.error);
  await owner.db.execute(sql`insert into external_documents (organization_id, title, client_id, state, page_count, created_by) values (${A.orgId}, 'Contrat d''entretien', ${payet.clientId}, 'SIGNE', 2, ${A.adminId})`);
  await client(A, "Hélène Grondin");
  await client(A, "Remise 50% Sarl");
  await client(A, "L'Atelier du Sud");
  await client(B, "Hélène Secrète");
  await seedIssuedInvoice(app, B, { issuedOn: "2026-11-02" });
});
afterAll(async () => {
  await owner.close();
  await app.close();
});

describe("fiche client", () => {
  it("toutes les pièces du client, brouillon compris, totaux de l'année au centime", async () => {
    const o = await as(A, (tx) => clientOverview(tx, payet.clientId, TODAY));
    expect(o).not.toBeNull();
    expect(o!.client.name).toBe("Mme Payet");
    expect(o!.totals).toEqual({ year: 2026, invoicedCents: 10_800, dueCents: 8_800, dueCount: 1 });
    const count = Object.fromEntries(o!.sections.map((s) => [s.key, s.count]));
    expect(count).toEqual({ QUOTES: 1, INVOICES: 2, FOLDERS: 1, MISSIONS: 1, DOCUMENTS: 1 });
    const inv = o!.sections.find((s) => s.key === "INVOICES")!.lines;
    expect(inv.map((l) => [l.label, l.state])).toEqual(expect.arrayContaining([[payet.number, "EN_RETARD"], [null, "BROUILLON"]]));
    expect(o!.sections.find((s) => s.key === "DOCUMENTS")!.lines[0]).toMatchObject({ label: "Contrat d'entretien", state: "SIGNE" });
  });

  it("section vide absente ; 5 lignes au plus, section complète sur demande", async () => {
    const id = await client(A, "Client sans rien");
    expect((await as(A, (tx) => clientOverview(tx, id, TODAY)))!.sections).toEqual([]);
    for (let i = 0; i < 6; i++) await owner.db.execute(sql`insert into missions (organization_id, title, client_id, created_by) values (${A.orgId}, ${`M${i}`}, ${id}, ${A.adminId})`);
    const short = await as(A, (tx) => clientOverview(tx, id, TODAY));
    expect(short!.sections).toEqual([expect.objectContaining({ key: "MISSIONS", count: 6 })]);
    expect(short!.sections[0]!.lines).toHaveLength(5);
    const full = await as(A, (tx) => clientOverview(tx, id, TODAY, "MISSIONS"));
    expect(full!.sections[0]!.lines).toHaveLength(6);
  });

  it("client d'une autre entreprise : rien", async () => {
    expect(await as(B, (tx) => clientOverview(tx, payet.clientId, TODAY))).toBeNull();
    expect(await as(B, (tx) => clientOverview(tx, "pas-un-uuid", TODAY))).toBeNull();
  });

  it("client archivé : fiche toujours lisible, marquée archivée", async () => {
    const id = await client(A, "Ancien client");
    await as(A, (tx) => setClientArchived(tx, id, true));
    expect((await as(A, (tx) => clientOverview(tx, id, TODAY)))!.client.archived).toBe(true);
  });
});

describe("résumé de « Mes clients » (une seule requête)", () => {
  it("factures à payer et dernière activité par client ; rien d'une autre entreprise", async () => {
    const s = await as(A, (tx) => clientSummaries(tx));
    const mine = s.find((x) => x.clientId === payet.clientId);
    expect(mine).toEqual({ clientId: payet.clientId, dueCount: 1, dueCents: 8_800, lastActivityAt: expect.any(String) });
    const b = await as(B, (tx) => clientSummaries(tx));
    expect(b.some((x) => x.clientId === payet.clientId)).toBe(false);
  });
});

describe("recherche globale", () => {
  const search = (o: SeededOrg, q: string) => as(o, (tx) => searchAll(tx, parseSearchQuery(q)!));
  const ids = (r: Awaited<ReturnType<typeof search>>, key: string) => r.groups.find((g) => g.key === key)?.items.map((i) => i.label) ?? [];

  it("nom sans accents ni majuscules ; jamais un client d'une autre entreprise", async () => {
    const r = await search(A, "helene");
    expect(ids(r, "CLIENTS")).toEqual(["Hélène Grondin"]);
  });

  it("mots dans le désordre, chacun dans le même champ (T4.1)", async () => {
    expect(ids(await search(A, "Grondin Hélène"), "CLIENTS")).toEqual(["Hélène Grondin"]);
    expect(ids(await search(A, "grondin  HELENE"), "CLIENTS")).toEqual(["Hélène Grondin"]);
    expect(ids(await search(A, "Grondin Martin"), "CLIENTS")).toEqual([]);
    expect(ids(await search(A, "radiateur pose"), "MISSIONS")).toEqual(["Pose radiateur"]);
    // Un mot dans le nom du client et l'autre dans le titre : pas le même champ, rien.
    expect(ids(await search(A, "pose helene"), "MISSIONS")).toEqual([]);
    expect(ids(await search(A, "sud l'atelier du"), "CLIENTS")).toEqual(["L'Atelier du Sud"]);
    expect(ids(await search(A, "50% remise"), "CLIENTS")).toEqual(["Remise 50% Sarl"]);
    expect(ids(await search(A, "remise 5_%"), "CLIENTS")).toEqual([]);
  });

  it("% et apostrophe pris comme du texte", async () => {
    expect(ids(await search(A, "50%"), "CLIENTS")).toEqual(["Remise 50% Sarl"]);
    expect(ids(await search(A, "l'atelier"), "CLIENTS")).toEqual(["L'Atelier du Sud"]);
    expect(ids(await search(A, "5_%"), "CLIENTS")).toEqual([]);
  });

  it("numéro de facture et montant exact (TTC ou HT) ; titres de dossier, mission et document", async () => {
    expect(ids(await search(A, payet.number), "INVOICES")).toContain(payet.number);
    expect(ids(await search(A, "108"), "INVOICES")).toContain(payet.number);
    expect(ids(await search(A, "90,00 €"), "INVOICES")).toContain(payet.number);
    expect(ids(await search(A, "pose"), "MISSIONS")).toEqual(["Pose radiateur"]);
    expect(ids(await search(A, "pose"), "FOLDERS")).toEqual(["Dossier de pose"]);
    expect(ids(await search(A, "entretien"), "DOCUMENTS")).toEqual(["Contrat d'entretien"]);
  });

  it("20 résultats au plus, groupes vides absents", async () => {
    for (let i = 0; i < 25; i++) await client(A, `Dupont ${i}`);
    const r = await search(A, "dupont");
    expect(r.groups.flatMap((g) => g.items)).toHaveLength(20);
    expect(r.groups.every((g) => g.items.length > 0)).toBe(true);
  });

  it("un groupe nombreux ne cache pas les autres : chaque groupe garde sa place (revue Fable I1)", async () => {
    for (let i = 0; i < 25; i++) await client(A, `Lagon ${i}`);
    await as(A, (tx) => openFolder(tx, { clientId: payet.clientId, listIds: [], title: "Dossier Lagon", by: A.adminId, now: new Date("2026-12-01T08:00:00Z") }));
    const r = await search(A, "lagon");
    expect(r.groups.flatMap((g) => g.items)).toHaveLength(20);
    expect(ids(r, "FOLDERS")).toEqual(["Dossier Lagon"]);
  });

  it("le numéro qui finit par la saisie passe en tête de son groupe (revue Fable I1)", async () => {
    // Factures plus récentes qui contiennent aussi « 001 » (…0010, …0011) : la triée par date passerait devant.
    const later: string[] = [];
    for (let i = 0; i < 10; i++) later.push((await seedIssuedInvoice(app, A, { issuedOn: "2026-12-10" })).number);
    expect(payet.number.endsWith("001")).toBe(true);
    expect(later.some((n) => n.includes("001") && !n.endsWith("001"))).toBe(true);
    expect(ids(await search(A, "001"), "INVOICES")[0]).toBe(payet.number);
  });

  it("filtre explicite sous superutilisateur : résumé « Mes clients » et lectures de l'export (revue Fable I3)", async () => {
    const [r] = await owner.db.execute<{ id: string }>(sql`insert into received_invoices (organization_id, platform_invoice_id, received_at, is_credit_note, seller_name, number, issue_date, currency, total_ht_cents, total_vat_cents, total_ttc_cents, amounts_to_check, state, state_changed_at)
      values (${A.orgId}, ${Math.floor(Math.random() * 1e12)}, '2026-11-20T08:00:00Z', false, 'Point P', 'FA/1', '2026-11-03', 'EUR', 100, 20, 120, false, 'A_REGARDER', now()) returning id`);
    const asOwner = <T>(o: SeededOrg, fn: (tx: Parameters<Parameters<typeof owner.db.transaction>[0]>[0]) => Promise<T>) =>
      owner.db.transaction(async (tx) => {
        await tx.execute(sql`select set_config('app.org_id', ${o.orgId}, true), set_config('app.role', 'ADMIN', true)`);
        return fn(tx);
      });
    const nov = { start: "2026-11-01", end: "2026-12-31" };
    const got = await asOwner(B, async (tx) => ({
      summaries: await clientSummaries(tx),
      sales: await exportSales(tx, nov),
      purchases: await exportPurchases(tx, nov, "Europe/Paris"),
      folders: await exportFolderIds(tx, nov, "Europe/Paris"),
      pdf: await readExportFile(tx, "INVOICE_PDF", payet.invoiceId),
      received: await readExportFile(tx, "RECEIVED_FILE", r!.id),
    }));
    expect(got.summaries.map((x) => x.clientId)).not.toContain(payet.clientId);
    expect(got.sales.map((x) => x.id)).not.toContain(payet.invoiceId);
    expect(got.sales).toHaveLength(1);
    expect(got.purchases).toEqual([]);
    expect(got.folders).toEqual([]);
    expect(got.pdf).toBeNull();
    expect(got.received).toBeNull();
    // Et l'entreprise A voit bien les siens (le test ne passe pas par une liste vide par erreur).
    const mine = await asOwner(A, async (tx) => ({ sales: await exportSales(tx, nov), purchases: await exportPurchases(tx, nov, "Europe/Paris"), pdf: await readExportFile(tx, "INVOICE_PDF", payet.invoiceId) }));
    expect(mine.sales.map((x) => x.id)).toContain(payet.invoiceId);
    expect(mine.purchases).toHaveLength(1);
    expect(mine.pdf).not.toBeNull();
  });

  it("client archivé trouvé et marqué", async () => {
    const id = await client(A, "Zébulon Archivé");
    await as(A, (tx) => setClientArchived(tx, id, true));
    const r = await search(A, "zebulon");
    expect(r.groups.find((g) => g.key === "CLIENTS")!.items[0]).toMatchObject({ label: "Zébulon Archivé", archived: true });
  });

  it("filtre explicite : même sous superutilisateur (RLS ignorée), seule l'entreprise déclarée est lue", async () => {
    const r = await owner.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.org_id', ${A.orgId}, true), set_config('app.role', 'ADMIN', true)`);
      return searchAll(tx, parseSearchQuery("helene")!);
    });
    expect(ids(r, "CLIENTS")).toEqual(["Hélène Grondin"]);
    const o = await owner.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.org_id', ${B.orgId}, true), set_config('app.role', 'ADMIN', true)`);
      return clientOverview(tx, payet.clientId, TODAY);
    });
    expect(o).toBeNull();
  });
});

describe("transaction en lecture seule", () => {
  it("instantané lecture seule : aucune écriture possible", async () => {
    const err = await withOrgContext(app.db, { orgId: A.orgId, userId: A.adminId, role: "ADMIN" }, (tx) => tx.execute(sql`insert into clients (organization_id, name, created_by) values (${A.orgId}, 'X', ${A.adminId})`), {
      readOnly: true,
    }).catch((e: unknown) => e);
    expect(String((err as { cause?: unknown }).cause)).toMatch(/read-only transaction/);
  });
});
