import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parsePeriod } from "@timbak/shared";
import { analyticsWindow, getAnalytics, loadAnalyticsFacts } from "./analytics.js";
import { cancelPayment, recordPayment } from "./invoice-payments.js";
import { listLedger } from "./micro.js";
import { withOrgContext } from "./org-context.js";
import { appDb, ownerDb, seedIssuedInvoice, seedQuoteReadyOrg, type SeededOrg } from "./test-helpers.js";

/*
 * T2.6 étape 1 (ADR-036) — lecture des faits de l'analyse : pièces émises seulement, mouvements du livre (sans le refus
 * « pas micro »), isolation entre entreprises.
 */
const owner = ownerDb();
const app = appDb();
let A: SeededOrg;
let B: SeededOrg;
const as = <T>(o: SeededOrg, fn: Parameters<typeof withOrgContext<T>>[2]) => withOrgContext<T>(app.db, { orgId: o.orgId, userId: o.adminId, role: "ADMIN" }, fn);
const DEC = parsePeriod("2026-12-01", "2026-12-31")!;
const TODAY = "2027-01-10";

beforeAll(async () => {
  A = await seedQuoteReadyOrg(owner, "AnaDbA");
  B = await seedQuoteReadyOrg(owner, "AnaDbB");
});
afterAll(async () => {
  await owner.close();
  await app.close();
});

describe("lecture des faits de l'analyse", () => {
  it("fenêtre : 13 mois jusqu'à la fin de période, et au moins 3 mois avant son début", () => {
    expect(analyticsWindow(DEC)).toEqual({ from: "2025-12-01", to: "2026-12-31" });
    expect(analyticsWindow(parsePeriod("2026-10-01", "2026-12-31")!)).toEqual({ from: "2025-12-01", to: "2026-12-31" });
  });

  it("entreprise qui facture la TVA, non micro : vendu HT, encaissé TTC net des annulations, délai ; B ne voit rien", async () => {
    const inv = await seedIssuedInvoice(app, A, { issuedOn: "2026-12-05" });
    const p1 = await as(A, (tx) => recordPayment(tx, inv.invoiceId, { paidOn: "2026-12-10", method: "VIREMENT", amountCents: 10_800 }, A.adminId));
    if ("error" in p1) throw new Error(p1.error);
    const c = await as(A, (tx) => cancelPayment(tx, inv.invoiceId, p1.id, A.adminId));
    expect(c).toBe("OK");
    const p2 = await as(A, (tx) => recordPayment(tx, inv.invoiceId, { paidOn: "2026-12-19", method: "VIREMENT", amountCents: 10_800 }, A.adminId));
    if ("error" in p2) throw new Error(p2.error);
    // Recette sans facture de 120 € TTC à 20 % (posée directement : non micro).
    await owner.db.execute(sql`insert into receipt_entries (organization_id, kind, received_on, amount_cents, method, nature, vat_bp, created_by)
      values (${A.orgId}, 'RECETTE', '2026-12-20', 12000, 'ESPECES', 'BIEN', 2000, ${A.adminId})`);
    // Brouillon : ignoré.
    await as(A, (tx) => tx.execute(sql`insert into invoices (organization_id, kind, client_id, payment_days, created_by) values (${A.orgId}, 'FACTURE', ${inv.clientId}, 30, ${A.adminId})`));

    const a = await as(A, (tx) => getAnalytics(tx, DEC, TODAY));
    expect(a.figures.sold.htCents).toBe(9_000 + 10_000);
    expect(a.figures.cashedTtcCents).toBe(10_800 + 12_000);
    expect(a.figures.collection).toEqual({ avgDays: 14, count: 1 });
    expect(a.figures.clients.rows).toEqual([{ key: inv.clientId, name: "Mme Payet", htCents: 9_000 }]);
    expect(a.figures.items.rows.map((r) => [r.label, r.missing])).toEqual([["Lignes sans article du catalogue", "NON_RENSEIGNE"]]);
    expect(a.profile).toMatchObject({ isMicro: false, chargesVat: true, territory: "FR_METRO" });

    const b = await as(B, (tx) => getAnalytics(tx, DEC, TODAY));
    expect(b.figures.sold.htCents).toBe(0);
    expect(b.figures.cashedTtcCents).toBe(0);
    expect(b.figures.clients.rows).toEqual([]);
    expect(await as(B, (tx) => loadAnalyticsFacts(tx, "2025-01-01", "2027-12-31"))).toMatchObject({ docs: [], lines: [], movements: [], paid: [] });
    // Le livre des recettes reste réservé aux micro-entreprises.
    expect(await as(A, (tx) => listLedger(tx, 2026))).toEqual({ error: "PAS_MICRO" });
  });

  it("date d'émission locale : une facture du 31 janvier compte en janvier ; devis signés lus à la date locale", async () => {
    await seedIssuedInvoice(app, B, { issuedOn: "2027-01-31", dueOn: "2027-03-02" });
    const jan = await as(B, (tx) => getAnalytics(tx, parsePeriod("2027-01-01", "2027-01-31")!, "2027-02-10"));
    const feb = await as(B, (tx) => getAnalytics(tx, parsePeriod("2027-02-01", "2027-02-28")!, "2027-02-10"));
    expect(jan.figures.sold.htCents).toBe(9_000);
    expect(feb.figures.sold.htCents).toBe(0);
    const facts = await as(B, (tx) => loadAnalyticsFacts(tx, "2020-01-01", "2030-12-31"));
    expect(facts.quotes.length).toBeGreaterThan(0);
    expect(facts.quotes.every((q) => /^\d{4}-\d{2}-\d{2}$/.test(q.signedOn))).toBe(true);
  });
});
