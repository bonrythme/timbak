import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { claimReport, createReport, knownPlatformIds, pendingReportItems, retryReport, savePlatformReportings, settleReport, type PendingReportItems } from "./einvoice-reports.js";
import { withOrgContext, type OrgContext } from "./org-context.js";
import { appDb, ownerDb, seedQuoteReadyOrg, type SeededOrg } from "./test-helpers.js";

/*
 * T2.4 étape 3c (ADR-034) — éléments à déclarer : lus depuis les copies figées, jamais deux fois, dans le bon ordre.
 */
const owner = ownerDb();
const app = appDb();
const TODAY = "2027-09-20";
const PDF = Buffer.from("%PDF-1.7 ".padEnd(200, "x"));
const SNAP = sql`'{"x":1}'::jsonb`;

const ctx = (o: SeededOrg): OrgContext => ({ orgId: o.orgId, userId: o.adminId, role: "ADMIN" });
const as = <T>(o: SeededOrg, fn: Parameters<typeof withOrgContext<T>>[2]) => withOrgContext<T>(app.db, ctx(o), fn);
const pending = (o: SeededOrg, today = TODAY) => as(o, (tx) => pendingReportItems(tx, today));

type Client = { kind: "PARTICULIER" | "PROFESSIONNEL" | null; postalCode: string | null; country?: string };
type Line = { nature: "BIEN" | "SERVICE"; vatBp: number; ht: number };
const PART: Client = { kind: "PARTICULIER", postalCode: "75011" };

async function connect(o: SeededOrg, activatedAt = "2027-01-01T08:00:00Z") {
  const siren = String(300_000_000 + Math.floor(Math.random() * 99_999_999));
  await as(o, (tx) =>
    tx.execute(sql`insert into einvoice_connections (organization_id, siren, env, token_ciphertext, state, activated_at, connected_by, connected_at)
      values (${o.orgId}, ${siren}, 'SANDBOX', decode(repeat('ab', 40), 'hex'), 'ACTIF', ${activatedAt}, ${o.adminId}, now())`),
  );
}

/** Facture (ou avoir) émise, faite comme le serveur : lignes, totaux par taux, copie figée du client. */
async function issue(o: SeededOrg, p: { day: string; client?: Client; lines: Line[]; kind?: "FACTURE" | "AVOIR" | "ACOMPTE"; credited?: string; debits?: boolean; orphanRate?: { vatBp: number; base: number; vat: number } }): Promise<string> {
  const c = p.client ?? PART;
  const kind = p.kind ?? "FACTURE";
  return as(o, async (tx) => {
    const clientId = (
      await tx.execute<{ id: string }>(sql`insert into clients (organization_id, name, kind, postal_code, country, created_by)
        values (${o.orgId}, 'Jeanne', ${c.kind}::client_kind, ${c.postalCode}, ${c.country ?? "FR"}, ${o.adminId}) returning id`)
    )[0]!.id;
    const id = (
      await tx.execute<{ id: string }>(sql`insert into invoices (organization_id, kind, client_id, credited_invoice_id, payment_days, operation_date, created_by)
        values (${o.orgId}, ${kind}::invoice_kind, ${clientId}, ${p.credited ?? null}, 30, ${p.day}, ${o.adminId}) returning id`)
    )[0]!.id;
    const byRate = new Map<number, number>();
    for (const [i, l] of p.lines.entries()) {
      await tx.execute(sql`insert into invoice_lines (organization_id, invoice_id, position, label, unit, qty_milli, unit_price_cents, vat_category, nature, vat_bp, line_total_cents)
        values (${o.orgId}, ${id}, ${i}, 'Ligne', 'FORFAIT', 1000, ${l.ht}, 'NORMAL', ${l.nature}::line_nature, ${l.vatBp}, ${l.ht})`);
      byRate.set(l.vatBp, (byRate.get(l.vatBp) ?? 0) + l.ht);
    }
    let ht = 0;
    let vat = 0;
    for (const [bp, base] of byRate) {
      const v = Math.round((base * bp) / 10_000);
      ht += base;
      vat += v;
      await tx.execute(sql`insert into invoice_vat_totals (organization_id, invoice_id, vat_bp, base_cents, vat_cents) values (${o.orgId}, ${id}, ${bp}, ${base}, ${v})`);
    }
    if (p.orphanRate) {
      const r = p.orphanRate;
      await tx.execute(sql`insert into invoice_vat_totals (organization_id, invoice_id, vat_bp, base_cents, vat_cents) values (${o.orgId}, ${id}, ${r.vatBp}, ${r.base}, ${r.vat})`);
    }
    const series = kind === "AVOIR" ? "A" : "F";
    const n = (
      await tx.execute<{ seq: number }>(sql`insert into invoice_counters (organization_id, series, year, last_seq) values (${o.orgId}, ${series}::invoice_series, 2027, 1)
        on conflict (organization_id, series, year) do update set last_seq = invoice_counters.last_seq + 1 returning last_seq as seq`)
    )[0]!.seq;
    await tx.execute(sql`insert into invoice_documents (organization_id, invoice_id, pdf, sha256) values (${o.orgId}, ${id}, ${PDF}, ${"a".repeat(64)})`);
    const client = JSON.stringify({ name: "Jeanne", kind: c.kind, postalCode: c.postalCode, ...(c.country ? { country: c.country } : {}) });
    const mentions = JSON.stringify(p.debits ? { vatOnDebits: "Option pour le paiement de la taxe d'après les débits" } : {});
    await tx.execute(sql`update invoices set status = 'EMISE', series = ${series}::invoice_series, year = 2027, seq = ${n}, number = ${`${series}-2027-${String(n).padStart(4, "0")}`}, issued_on = ${p.day},
      due_on = ${p.day}, operation_nature = 'BIENS_ET_SERVICES', charges_vat = true, total_ht_cents = ${ht}, total_vat_cents = ${vat}, total_ttc_cents = ${ht + vat},
      company_snapshot = ${SNAP}, client_snapshot = ${client}::jsonb, mentions_snapshot = ${mentions}::jsonb, issued_by = ${o.adminId}, issued_at = now(), updated_at = now() where id = ${id}`);
    return id;
  });
}
const pay = (o: SeededOrg, inv: string, day: string, cents: number) =>
  as(o, async (tx) => (await tx.execute<{ id: string }>(sql`insert into invoice_payments (organization_id, invoice_id, paid_on, method, amount_cents, created_by) values (${o.orgId}, ${inv}, ${day}, 'VIREMENT', ${cents}, ${o.adminId}) returning id`))[0]!.id);
const cancelPay = (o: SeededOrg, paymentId: string, createdAt: string) =>
  as(o, async (tx) => {
    const p = (await tx.execute<{ invoice_id: string; paid_on: string; amount_cents: string }>(sql`select invoice_id, paid_on::text, amount_cents::text from invoice_payments where id = ${paymentId}`))[0]!;
    return (
      await tx.execute<{ id: string }>(sql`insert into invoice_payments (organization_id, invoice_id, paid_on, method, amount_cents, cancels_payment_id, created_by, created_at)
        values (${o.orgId}, ${p.invoice_id}, ${p.paid_on}, 'VIREMENT', ${Number(p.amount_cents)}, ${paymentId}, ${o.adminId}, ${createdAt}) returning id`)
    )[0]!.id;
  });
const recette = (o: SeededOrg, day: string, cents: number, vatBp: number | null, nature: "BIEN" | "SERVICE" = "SERVICE") =>
  as(o, async (tx) => (await tx.execute<{ id: string }>(sql`insert into receipt_entries (organization_id, kind, received_on, amount_cents, method, nature, vat_bp, created_by)
    values (${o.orgId}, 'RECETTE', ${day}, ${cents}, 'ESPECES', ${nature}::line_nature, ${vatBp}, ${o.adminId}) returning id`))[0]!.id);
/** Rattache tout ce qui est en attente, comme le ferait la nuit (contenu factice). */
const attachAll = (o: SeededOrg, p: PendingReportItems) =>
  as(o, async (tx) => {
    const P = [{ x: 1 }];
    if (p.transactions.length) await createReport(tx, "TRANSACTIONS", P, [], p.transactions.map(({ source, sourceId, day }) => ({ source, sourceId, day })));
    if (p.payments.length) await createReport(tx, "PAIEMENTS", P, [], p.payments.map(({ source, sourceId, day }) => ({ source, sourceId, day })));
  });
/** Les envois en attente partent (comme une nuit réussie). */
const sendAll = (o: SeededOrg) =>
  as(o, async (tx) => {
    const rs = await tx.execute<{ id: string }>(sql`select id from einvoice_reports where state = 'EN_ATTENTE'`);
    for (const r of rs) {
      await claimReport(tx, r.id, new Date());
      await settleReport(tx, r.id, { state: "ENVOYE", ids: [1] }, new Date());
    }
  });
const ids = (xs: { sourceId: string }[]) => xs.map((x) => x.sourceId).sort();

let A: SeededOrg;
let B: SeededOrg;
beforeAll(async () => {
  A = await seedQuoteReadyOrg(owner, "RepA");
  B = await seedQuoteReadyOrg(owner, "RepB");
  await connect(A);
  await connect(B);
});
afterAll(async () => {
  await owner.close();
  await app.close();
});

describe("éléments à déclarer", () => {
  it("facture mixte à un particulier : ventes par nature et par taux ; paiement : part prestations ; rien avant le plancher ni aujourd'hui", async () => {
    const inv = await issue(A, { day: "2027-09-05", lines: [{ nature: "BIEN", vatBp: 2000, ht: 30_000 }, { nature: "SERVICE", vatBp: 1000, ht: 50_000 }] });
    const before = await issue(A, { day: "2027-08-31", lines: [{ nature: "SERVICE", vatBp: 2000, ht: 1_000 }] });
    const today = await issue(A, { day: TODAY, lines: [{ nature: "SERVICE", vatBp: 2000, ht: 1_000 }] });
    const p1 = await pay(A, inv, "2027-09-06", 50_000);
    const p = await pending(A);
    const t = p.transactions.find((x) => x.sourceId === inv)!;
    expect(t).toMatchObject({ source: "FACTURE", day: "2027-09-05" });
    expect(t.parts).toEqual([
      { day: "2027-09-05", category: "TLB1", vatBp: 2000, htCents: 30_000, vatCents: 6_000 },
      { day: "2027-09-05", category: "TPS1", vatBp: 1000, htCents: 50_000, vatCents: 5_000 },
    ]);
    expect(p.transactions.map((x) => x.sourceId)).not.toContain(before);
    expect(p.transactions.map((x) => x.sourceId)).not.toContain(today);
    expect(p.payments.find((x) => x.sourceId === p1)).toEqual({ source: "PAIEMENT", sourceId: p1, day: "2027-09-06", parts: [{ day: "2027-09-06", vatBp: 1000, amountCents: 30_220 }] });
    await attachAll(A, p);
  });

  it("un élément rattaché n'est jamais rendu à nouveau ; une recette saisie en retard part avec sa propre date", async () => {
    const inv = await issue(A, { day: "2027-09-03", lines: [{ nature: "SERVICE", vatBp: 2000, ht: 10_000 }] });
    await attachAll(A, await pending(A));
    expect(ids((await pending(A)).transactions)).not.toContain(inv);
    const late = await recette(A, "2027-09-03", 12_000, 2000);
    const p = await pending(A);
    expect(p.transactions.find((x) => x.sourceId === late)).toEqual({ source: "RECETTE", sourceId: late, day: "2027-09-03", parts: [{ day: "2027-09-03", category: "TPS1", vatBp: 2000, htCents: 10_000, vatCents: 2_000 }] });
    expect(p.payments.find((x) => x.sourceId === late)).toEqual({ source: "RECETTE", sourceId: late, day: "2027-09-03", parts: [{ day: "2027-09-03", vatBp: 2000, amountCents: 12_000 }] });
    expect(p.transactions.map((x) => x.sourceId)).toEqual([late]);
    await attachAll(A, p);
    expect((await pending(A)).transactions).toEqual([]);
  });

  it("paiement annulé avant l'envoi : ni l'un ni l'autre ; annulé après : seule l'annulation, en négatif, au jour où elle est notée", async () => {
    const inv = await issue(A, { day: "2027-09-07", lines: [{ nature: "SERVICE", vatBp: 2000, ht: 10_000 }] });
    const early = await pay(A, inv, "2027-09-08", 6_000);
    const earlyCancel = await cancelPay(A, early, "2027-09-09T10:00:00Z");
    let p = await pending(A);
    expect(ids(p.payments)).not.toContain(early);
    expect(ids(p.payments)).not.toContain(earlyCancel);
    const sent = await pay(A, inv, "2027-09-08", 6_000);
    p = await pending(A);
    expect(ids(p.payments)).toContain(sent);
    await attachAll(A, p);
    await sendAll(A);
    const late = await cancelPay(A, sent, "2027-09-12T10:00:00Z");
    p = await pending(A);
    expect(p.payments).toEqual([{ source: "ANNULATION_PAIEMENT", sourceId: late, day: "2027-09-12", parts: [{ day: "2027-09-12", vatBp: 2000, amountCents: -6_000 }] }]);
    await attachAll(A, p);
  });

  it("annulation d'un paiement dont l'envoi a été refusé : retenue tant que l'original n'est pas parti (revue I4)", async () => {
    const o = await seedQuoteReadyOrg(owner, "RepI4");
    await connect(o);
    const inv = await issue(o, { day: "2027-09-05", lines: [{ nature: "SERVICE", vatBp: 2000, ht: 10_000 }] });
    const paid = await pay(o, inv, "2027-09-06", 12_000);
    await attachAll(o, { ...(await pending(o)), transactions: [] });
    const rid = (await as(o, (tx) => tx.execute<{ id: string }>(sql`select report_id as id from einvoice_report_items where source_id = ${paid}`)))[0]!.id;
    await as(o, (tx) => claimReport(tx, rid, new Date()));
    await as(o, (tx) => settleReport(tx, rid, { state: "REFUSE", failure: "x" }, new Date()));
    const cancel = await cancelPay(o, paid, "2027-09-08T10:00:00Z");
    expect(ids((await pending(o)).payments)).not.toContain(cancel);
    await as(o, (tx) => retryReport(tx, rid, o.adminId));
    await as(o, (tx) => claimReport(tx, rid, new Date()));
    expect(ids((await pending(o)).payments)).not.toContain(cancel);
    await as(o, (tx) => settleReport(tx, rid, { state: "ENVOYE", ids: [1] }, new Date()));
    expect(ids((await pending(o)).payments)).toContain(cancel);
  });

  it("avoir : négatif le jour de son émission ; option sur les débits : aucun encaissement ; biens seuls : aucun encaissement", async () => {
    const inv = await issue(A, { day: "2027-09-10", lines: [{ nature: "SERVICE", vatBp: 2000, ht: 10_000 }] });
    const av = await issue(A, { day: "2027-09-11", kind: "AVOIR", credited: inv, lines: [{ nature: "SERVICE", vatBp: 2000, ht: 4_000 }] });
    const debits = await issue(A, { day: "2027-09-10", debits: true, lines: [{ nature: "SERVICE", vatBp: 2000, ht: 10_000 }] });
    const goods = await issue(A, { day: "2027-09-10", lines: [{ nature: "BIEN", vatBp: 2000, ht: 10_000 }] });
    const pd = await pay(A, debits, "2027-09-12", 12_000);
    const pg = await pay(A, goods, "2027-09-12", 12_000);
    const p = await pending(A);
    expect(p.transactions.find((x) => x.sourceId === av)!.parts).toEqual([{ day: "2027-09-11", category: "TPS1", vatBp: 2000, htCents: -4_000, vatCents: -800 }]);
    expect(ids(p.payments)).not.toContain(pd);
    expect(ids(p.payments)).not.toContain(pg);
    await attachAll(A, p);
  });

  it("la copie figée décide (pas la fiche du jour) ; pro, étranger, territoire voisin, sans type, sans code postal → à regarder", async () => {
    const snapPart = await issue(A, { day: "2027-09-13", lines: [{ nature: "SERVICE", vatBp: 2000, ht: 1_000 }] });
    await as(A, (tx) => tx.execute(sql`update clients set kind = 'PROFESSIONNEL', country = 'BE' where id = (select client_id from invoices where id = ${snapPart})`));
    const pro = await issue(A, { day: "2027-09-13", client: { kind: "PROFESSIONNEL", postalCode: "75011" }, lines: [{ nature: "SERVICE", vatBp: 2000, ht: 1_000 }] });
    const be = await issue(A, { day: "2027-09-13", client: { kind: "PARTICULIER", postalCode: "1000", country: "BE" }, lines: [{ nature: "SERVICE", vatBp: 2000, ht: 1_000 }] });
    const reunion = await issue(A, { day: "2027-09-13", client: { kind: "PARTICULIER", postalCode: "97400" }, lines: [{ nature: "SERVICE", vatBp: 2000, ht: 1_000 }] });
    const noType = await issue(A, { day: "2027-09-13", client: { kind: null, postalCode: "75011" }, lines: [{ nature: "SERVICE", vatBp: 2000, ht: 1_000 }] });
    const noCp = await issue(A, { day: "2027-09-13", client: { kind: "PARTICULIER", postalCode: null }, lines: [{ nature: "SERVICE", vatBp: 2000, ht: 1_000 }] });
    const p = await pending(A);
    expect(ids(p.transactions)).toEqual([snapPart]);
    const why = Object.fromEntries(p.toReview.map((r) => [r.invoiceId, r.reason]));
    expect(why).toMatchObject({ [pro]: "PROFESSIONNEL", [be]: "ETRANGER", [reunion]: "ETRANGER", [noType]: "TYPE_A_PRECISER", [noCp]: "CODE_POSTAL_A_COMPLETER" });
    // Fiche complétée après coup (type, code postal) : la nuit suivante, la facture part.
    await as(A, (tx) => tx.execute(sql`update clients set kind = 'PARTICULIER' where id = (select client_id from invoices where id = ${noType})`));
    await as(A, (tx) => tx.execute(sql`update clients set postal_code = '75012' where id = (select client_id from invoices where id = ${noCp})`));
    expect(ids((await pending(A)).transactions)).toEqual([noCp, noType, snapPart].sort());
    await attachAll(A, await pending(A));
  });

  it("ligne offerte à un autre taux : la facture est déclarée ; totaux sans ligne : « à regarder », jamais perdue (revue C2)", async () => {
    const o = await seedQuoteReadyOrg(owner, "RepC2");
    await connect(o);
    const free = await issue(o, { day: "2027-09-05", lines: [{ nature: "SERVICE", vatBp: 2000, ht: 10_000 }, { nature: "BIEN", vatBp: 550, ht: 0 }] });
    // Cas impossible par le serveur : un taux sans aucune ligne.
    const odd = await issue(o, { day: "2027-09-06", lines: [{ nature: "SERVICE", vatBp: 2000, ht: 5_000 }], orphanRate: { vatBp: 1000, base: 100, vat: 10 } });
    const p = await pending(o);
    expect(ids(p.transactions)).toEqual([free]);
    expect(p.transactions[0]!.parts).toEqual([{ day: "2027-09-05", category: "TPS1", vatBp: 2000, htCents: 10_000, vatCents: 2_000 }]);
    expect(p.toReview).toEqual([expect.objectContaining({ invoiceId: odd, reason: "MONTANTS_A_VERIFIER" })]);
  });

  it("isolation : B ne voit rien de A ; sans branchement, rien", async () => {
    await issue(A, { day: "2027-09-14", lines: [{ nature: "SERVICE", vatBp: 2000, ht: 1_000 }] });
    expect(await pending(B)).toEqual({ transactions: [], payments: [], toReview: [] });
    const C = await seedQuoteReadyOrg(owner, "RepC");
    await issue(C, { day: "2027-09-14", lines: [{ nature: "SERVICE", vatBp: 2000, ht: 1_000 }] });
    expect(await pending(C)).toEqual({ transactions: [], payments: [], toReview: [] });
  });

  it("envoi : réclamé, refusé, [Réessayer] journalisé seulement après un refus ; envoyé : identifiants connus ; transmissions : refus détecté une fois", async () => {
    const id = await as(A, (tx) => createReport(tx, "PAIEMENTS", [{ x: 1 }], [{ day: "2027-09-15", cents: 100 }], []));
    expect(await as(A, (tx) => retryReport(tx, id, A.adminId))).toBe("PAS_REFUSE");
    expect(await as(A, (tx) => claimReport(tx, id, new Date()))).toMatchObject({ id, kind: "PAIEMENTS" });
    expect(await as(A, (tx) => claimReport(tx, id, new Date()))).toBeNull();
    expect(await as(A, (tx) => settleReport(tx, id, { state: "REFUSE", failure: "tax_percent invalide" }, new Date()))).toBe("OK");
    expect(await as(A, (tx) => retryReport(tx, id, A.adminId))).toBe("OK");
    const audit = await owner.db.execute(sql`select 1 from audit_logs where entity_id = ${id} and action = 'EINVOICE_REPORT_RETRIED'`);
    expect(audit.length).toBe(1);
    await as(A, (tx) => claimReport(tx, id, new Date()));
    expect(await as(A, (tx) => settleReport(tx, id, { state: "ENVOYE", ids: [901, 902] }, new Date()))).toBe("OK");
    expect(await as(A, (tx) => settleReport(tx, id, { state: "EN_ATTENTE" }, new Date()))).toBe("DEJA_TRANCHE");
    expect([...(await as(A, (tx) => knownPlatformIds(tx, "PAIEMENTS")))]).toEqual(expect.arrayContaining([901, 902]));
    expect(await as(B, (tx) => retryReport(tx, id, B.adminId))).toBe("INTROUVABLE");
    const r = { id: 7001 + Math.floor(Math.random() * 1e6), kind: "transaction" as const, start: "2027-09-01", end: "2027-09-10", at: "2027-09-12T08:00:00Z" };
    expect(await as(A, (tx) => savePlatformReportings(tx, [{ ...r, status: "ppf:ereporting" }]))).toEqual({ newlyRejected: [] });
    expect(await as(A, (tx) => savePlatformReportings(tx, [{ ...r, status: "ppf:ereporting-rejected" }]))).toEqual({ newlyRejected: [r.id] });
    expect(await as(A, (tx) => savePlatformReportings(tx, [{ ...r, status: "ppf:ereporting-rejected" }]))).toEqual({ newlyRejected: [] });
  });
});
