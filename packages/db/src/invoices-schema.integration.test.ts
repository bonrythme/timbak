import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withOrgContext, type OrgContext } from "./org-context.js";
import { appDb, countAs, ownerDb, seedOrg, type SeededOrg } from "./test-helpers.js";

/*
 * T2.3 (ADR-028) — verrous de la migration 0012 : facture émise figée, numéro venu du compteur, compteur qui ne fait
 * que monter, tables en ajout seulement, isolation entre entreprises et salarié sans accès.
 */
const owner = ownerDb();
const app = appDb();
let A: SeededOrg;
let B: SeededOrg;

const ctx = (o: SeededOrg, role: "ADMIN" | "FIELD" | "SYSTEM" = "ADMIN"): OrgContext => ({ orgId: o.orgId, userId: role === "FIELD" ? o.fieldId : o.adminId, role });
const as = <T>(o: SeededOrg, fn: Parameters<typeof withOrgContext<T>>[2], role: "ADMIN" | "FIELD" | "SYSTEM" = "ADMIN") => withOrgContext<T>(app.db, ctx(o, role), fn);
const PDF = Buffer.from("%PDF-1.7 ".padEnd(200, "x"));
const HASH = "a".repeat(64);
const SNAP = sql`'{"x":1}'::jsonb`;

async function client(o: SeededOrg): Promise<string> {
  const r = await owner.db.execute<{ id: string }>(sql`insert into clients (organization_id, name, created_by, kind, address_line1, postal_code, city)
    values (${o.orgId}, 'M. Hoarau', ${o.adminId}, 'PROFESSIONNEL', '1 rue', '97400', 'Saint-Denis') returning id`);
  return r[0]!.id;
}

/** Brouillon d'une ligne (créé comme l'API, sous RLS). */
async function draft(o: SeededOrg, kind: "FACTURE" | "AVOIR" = "FACTURE", credited: string | null = null): Promise<string> {
  const c = await client(o);
  return as(o, async (tx) => {
    const r = await tx.execute<{ id: string }>(sql`insert into invoices (organization_id, kind, client_id, credited_invoice_id, payment_days, operation_date, created_by)
      values (${o.orgId}, ${kind}, ${c}, ${credited}, 30, '2026-12-10', ${o.adminId}) returning id`);
    const id = r[0]!.id;
    await tx.execute(sql`insert into invoice_lines (organization_id, invoice_id, position, label, unit, qty_milli, unit_price_cents, vat_category, nature)
      values (${o.orgId}, ${id}, 0, 'Pose', 'HEURE', 2000, 4500, 'NORMAL', 'SERVICE')`);
    return id;
  });
}

/** Émission minimale faite comme le serveur : compteur + 1, puis passage à EMISE avec ce rang. */
async function issue(o: SeededOrg, id: string, opts: { seqOverride?: number; role?: "ADMIN" | "SYSTEM"; issuedBy?: string } = {}): Promise<number> {
  return as(
    o,
    async (tx) => {
      const [{ kind }] = (await tx.execute<{ kind: string }>(sql`select kind from invoices where id = ${id} for update`)) as unknown as [{ kind: string }];
      const series = kind === "FACTURE" ? "F" : "A";
      const c = await tx.execute<{ seq: number }>(sql`insert into invoice_counters (organization_id, series, year, last_seq) values (${o.orgId}, ${series}, 2026, 1)
        on conflict (organization_id, series, year) do update set last_seq = invoice_counters.last_seq + 1 returning last_seq as seq`);
      const seq = opts.seqOverride ?? c[0]!.seq;
      const number = `${series}-2026-${String(seq).padStart(4, "0")}`;
      await tx.execute(sql`update invoice_lines set vat_bp = 2000, line_total_cents = 9000 where invoice_id = ${id}`);
      await tx.execute(sql`insert into invoice_vat_totals (organization_id, invoice_id, vat_bp, base_cents, vat_cents) values (${o.orgId}, ${id}, 2000, 9000, 1800)`);
      await tx.execute(sql`insert into invoice_documents (organization_id, invoice_id, pdf, sha256) values (${o.orgId}, ${id}, ${PDF}, ${HASH})`);
      await tx.execute(sql`update invoices set status = 'EMISE', series = ${series}, year = 2026, seq = ${seq}, number = ${number}, issued_on = '2026-12-14',
        due_on = '2027-01-13', operation_nature = 'SERVICES', charges_vat = true, total_ht_cents = 9000, total_vat_cents = 1800, total_ttc_cents = 10800,
        company_snapshot = ${SNAP}, client_snapshot = ${SNAP}, mentions_snapshot = ${SNAP}, issued_by = ${opts.issuedBy ?? o.adminId}, issued_at = now(), updated_at = now()
        where id = ${id}`);
      return seq;
    },
    opts.role ?? "ADMIN",
  );
}

beforeAll(async () => {
  A = await seedOrg(owner, "FactA");
  B = await seedOrg(owner, "FactB");
});
afterAll(async () => {
  await owner.close();
  await app.close();
});

describe("facture émise immuable (ADR-007)", () => {
  it("un brouillon se modifie et se supprime", async () => {
    const id = await draft(A);
    await as(A, (tx) => tx.execute(sql`update invoices set note = 'ok', updated_at = now() where id = ${id}`));
    await as(A, (tx) => tx.execute(sql`delete from invoices where id = ${id}`));
    expect(await countAs(owner, "invoices", `id = '${id}'`)).toBe(0);
  });

  it("une facture émise ne se modifie ni ne se supprime, même pour le propriétaire de la base", async () => {
    const id = await draft(A);
    await issue(A, id);
    for (const q of [
      `update invoices set note = 'x' where id = '${id}'`,
      `update invoices set total_ttc_cents = 1 where id = '${id}'`,
      `delete from invoices where id = '${id}'`,
      `update invoice_lines set unit_price_cents = 1 where invoice_id = '${id}'`,
      `delete from invoice_lines where invoice_id = '${id}'`,
      `insert into invoice_lines (organization_id, invoice_id, position, label, unit, qty_milli, unit_price_cents, vat_category, nature) values ('${A.orgId}', '${id}', 5, 'x', 'HEURE', 1000, 1, 'NORMAL', 'SERVICE')`,
      `update invoice_vat_totals set vat_cents = 0 where invoice_id = '${id}'`,
      `delete from invoice_documents where invoice_id = '${id}'`,
      `update invoice_documents set sha256 = '${"b".repeat(64)}' where invoice_id = '${id}'`,
    ]) {
      await expect(owner.db.execute(sql.raw(q)), q).rejects.toThrow();
    }
    await expect(owner.db.execute(sql.raw("truncate invoices cascade"))).rejects.toThrow();
  });

  it("une facture ne naît pas émise", async () => {
    await expect(
      owner.db.execute(sql`insert into invoices (organization_id, kind, status, payment_days, created_by) values (${A.orgId}, 'FACTURE', 'EMISE', 30, ${A.adminId})`),
    ).rejects.toThrow();
  });

  it("seul le dirigeant connecté émet, en son nom", async () => {
    await expect(issue(A, await draft(A), { role: "SYSTEM" })).rejects.toThrow();
    await expect(issue(A, await draft(A), { issuedBy: A.fieldId })).rejects.toThrow();
  });

  it("la base refuse un rang qui ne vient pas du compteur", async () => {
    await issue(A, await draft(A)); // le compteur existe
    const err = await issue(A, await draft(A), { seqOverride: 900 }).catch((e: unknown) => e);
    expect(String((err as { cause?: { message?: string } }).cause?.message)).toMatch(/compteur/);
  });

  it("factures et avoirs dans deux séries séparées", async () => {
    const o = await seedOrg(owner, "FactSeries");
    const f = await draft(o);
    expect(await issue(o, f)).toBe(1);
    expect(await issue(o, await draft(o, "AVOIR", f))).toBe(1);
    expect(await issue(o, await draft(o))).toBe(2);
  });
});

describe("compteur de factures", () => {
  it("ne recule pas, ne saute pas, ne se supprime pas", async () => {
    const o = await seedOrg(owner, "FactCpt");
    await issue(o, await draft(o));
    const w = `organization_id = '${o.orgId}'`;
    await expect(owner.db.execute(sql.raw(`update invoice_counters set last_seq = 0 where ${w}`))).rejects.toThrow();
    await expect(owner.db.execute(sql.raw(`update invoice_counters set last_seq = 5 where ${w}`))).rejects.toThrow();
    await expect(owner.db.execute(sql.raw(`delete from invoice_counters where ${w}`))).rejects.toThrow();
  });

  it("numéro de départ : une seule fois, avant la première facture de l'année", async () => {
    const o = await seedOrg(owner, "FactStart");
    const start = (n: number) => as(o, (tx) => tx.execute(sql`insert into invoice_counters (organization_id, series, year, last_seq, start_set_at) values (${o.orgId}, 'F', 2026, ${n}, now())`));
    await start(41);
    await expect(start(50)).rejects.toThrow();
    expect(await issue(o, await draft(o))).toBe(42);
    const late = await seedOrg(owner, "FactLate");
    await issue(late, await draft(late));
    await expect(
      as(late, (tx) => tx.execute(sql`insert into invoice_counters (organization_id, series, year, last_seq, start_set_at) values (${late.orgId}, 'A', 2026, 3, now())`)),
    ).resolves.toBeDefined(); // autre série, pas encore commencée
  });

  it("le numéro de départ est refusé à une tâche de fond", async () => {
    const o = await seedOrg(owner, "FactStartSys");
    await expect(
      as(o, (tx) => tx.execute(sql`insert into invoice_counters (organization_id, series, year, last_seq, start_set_at) values (${o.orgId}, 'F', 2026, 5, now())`), "SYSTEM"),
    ).rejects.toThrow();
  });
});

describe("paiements", () => {
  it("en ajout seulement, sur une facture émise, annulation unique et cohérente", async () => {
    const id = await draft(A);
    const pay = (amount: number, cancels: string | null = null) =>
      as(A, (tx) =>
        tx.execute<{ id: string }>(sql`insert into invoice_payments (organization_id, invoice_id, paid_on, method, amount_cents, cancels_payment_id, created_by)
          values (${A.orgId}, ${id}, '2026-12-14', 'VIREMENT', ${amount}, ${cancels}, ${A.adminId}) returning id`),
      );
    await expect(pay(100)).rejects.toThrow(); // brouillon
    await issue(A, id);
    const p = (await pay(5000))[0]!.id;
    await expect(pay(4000, p)).rejects.toThrow(); // montant différent
    const c = (await pay(5000, p))[0]!.id;
    await expect(pay(5000, p)).rejects.toThrow(); // déjà annulé
    await expect(pay(5000, c)).rejects.toThrow(); // on n'annule pas une annulation
    await expect(owner.db.execute(sql.raw(`update invoice_payments set amount_cents = 1 where id = '${p}'`))).rejects.toThrow();
    await expect(owner.db.execute(sql.raw(`delete from invoice_payments where id = '${p}'`))).rejects.toThrow();
  });
});

describe("contrôles", () => {
  it("SIREN du client : 9 chiffres", async () => {
    await expect(owner.db.execute(sql`insert into clients (organization_id, name, created_by, siren) values (${A.orgId}, 'X', ${A.adminId}, '12345678')`)).rejects.toThrow();
  });

  it("retour client : ajoute au stock physique, jamais au réservé", async () => {
    const item = await owner.db.execute<{ id: string }>(sql`insert into catalog_items (organization_id, kind, label, unit, unit_price_cents, vat_category, created_by)
      values (${A.orgId}, 'ARTICLE', ${"Radiateur " + crypto.randomUUID()}, 'PIECE', 100, 'NORMAL', ${A.adminId}) returning id`);
    const mv = (phys: number, res: number) =>
      as(A, (tx) => tx.execute(sql`insert into stock_movements (organization_id, item_id, kind, physical_delta_milli, reserved_delta_milli, source_kind, source_id)
        values (${A.orgId}, ${item[0]!.id}, 'RETOUR_CLIENT', ${phys}, ${res}, 'FACTURE', ${crypto.randomUUID()})`));
    await expect(mv(1000, 1000)).rejects.toThrow();
    await expect(mv(-1000, 0)).rejects.toThrow();
    await expect(mv(1000, 0)).resolves.toBeDefined();
  });

  it("émission et avoir : empreinte et utilisateur obligatoires au journal", async () => {
    await expect(
      owner.db.execute(sql`insert into audit_logs (organization_id, user_id, action, entity_type, entity_id) values (${A.orgId}, ${A.adminId}, 'INVOICE_ISSUED', 'INVOICE', ${crypto.randomUUID()})`),
    ).rejects.toThrow();
  });
});

describe("isolation et rôles", () => {
  const tables = ["invoice_settings", "invoices", "invoice_lines", "invoice_vat_totals", "invoice_counters", "invoice_documents", "invoice_payments"];

  it("A ne voit aucune ligne de B, le salarié ne voit rien", async () => {
    const idB = await draft(B);
    await issue(B, idB);
    await as(B, (tx) => tx.execute(sql`insert into invoice_settings (organization_id, payment_days, late_penalty_text, discount_text, vat_on_debits, approved_center) values (${B.orgId}, 30, 'x', 'néant', false, false)`));
    await as(B, (tx) => tx.execute(sql`insert into invoice_payments (organization_id, invoice_id, paid_on, method, amount_cents, created_by) values (${B.orgId}, ${idB}, '2026-12-14', 'CHEQUE', 10, ${B.adminId})`));
    for (const t of tables) {
      const seenByA = await as(A, (tx) => tx.execute<{ n: string }>(sql.raw(`select count(*)::text as n from ${t} where organization_id = '${B.orgId}'`)));
      expect(Number(seenByA[0]!.n), t).toBe(0);
      const seenByField = await as(B, (tx) => tx.execute<{ n: string }>(sql.raw(`select count(*)::text as n from ${t}`)), "FIELD");
      expect(Number(seenByField[0]!.n), t).toBe(0);
    }
  });

  it("A ne peut pas écrire chez B, ni rattacher une facture à un client de B", async () => {
    const cB = await client(B);
    await expect(
      as(A, (tx) => tx.execute(sql`insert into invoices (organization_id, kind, payment_days, created_by) values (${B.orgId}, 'FACTURE', 30, ${A.adminId})`)),
    ).rejects.toThrow();
    await expect(
      as(A, (tx) => tx.execute(sql`insert into invoices (organization_id, kind, client_id, payment_days, created_by) values (${A.orgId}, 'FACTURE', ${cB}, 30, ${A.adminId})`)),
    ).rejects.toThrow();
  });

  it("le salarié ne peut rien écrire", async () => {
    await expect(
      as(A, (tx) => tx.execute(sql`insert into invoices (organization_id, kind, payment_days, created_by) values (${A.orgId}, 'FACTURE', 30, ${A.fieldId})`), "FIELD"),
    ).rejects.toThrow();
  });
});
