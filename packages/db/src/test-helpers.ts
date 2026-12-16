import { createHash } from "node:crypto";
import type { FrozenQuote } from "@timbak/shared";
import { eq, sql } from "drizzle-orm";
import { createDb, type DbHandle } from "./client.js";
import { withOrgContext } from "./org-context.js";
import { approvePendingAction, claimPendingAction, createPendingAction, finishPendingAction, payloadSha256 } from "./pending-actions.js";
import { createClient, createDraft, getQuote, signQuote } from "./quotes.js";
import { leaderSignatures, organizations, organizationTaxSettings, users } from "./schema/index.js";

/** Connexion propriétaire (migrations, préparation des données de test : contourne la RLS en dev). */
export function ownerDb(): DbHandle {
  return createDb(process.env["DATABASE_URL"] ?? "postgres://timbak:timbak@localhost:5432/timbak");
}

/** Connexion de l'API : rôle `timbak_app`, soumis à la RLS. */
export function appDb(): DbHandle {
  return createDb(process.env["APP_DATABASE_URL"] ?? "postgres://timbak_app:timbak_app@localhost:5432/timbak");
}

export interface SeededOrg {
  orgId: string;
  adminId: string;
  fieldId: string;
}

/** Crée une entreprise avec un dirigeant et un salarié, via la connexion propriétaire. */
export async function seedOrg(owner: DbHandle, label: string): Promise<SeededOrg> {
  const suffix = `${label}-${crypto.randomUUID().slice(0, 8)}`.toLowerCase();
  const [org] = await owner.db.insert(organizations).values({ name: `Entreprise ${label}` }).returning();
  if (!org) throw new Error("seedOrg : organisation non créée");
  const [admin] = await owner.db
    .insert(users)
    .values({ organizationId: org.id, email: `dirigeant-${suffix}@exemple.fr`, displayName: `Dirigeant ${label}`, role: "ADMIN" })
    .returning();
  const [field] = await owner.db
    .insert(users)
    .values({ organizationId: org.id, displayName: `Salarié ${label}`, role: "FIELD" })
    .returning();
  if (!admin || !field) throw new Error("seedOrg : utilisateurs non créés");
  return { orgId: org.id, adminId: admin.id, fieldId: field.id };
}

export async function countAs(owner: DbHandle, table: string, where: string): Promise<number> {
  const rows = await owner.db.execute<{ n: string }>(sql.raw(`select count(*)::text as n from ${table} where ${where}`));
  return Number(rows[0]?.n ?? 0);
}

/** Entreprise prête à signer des devis : identité, réglages fiscaux (TVA), signature du dirigeant (T2.2). */
export async function seedQuoteReadyOrg(owner: DbHandle, label: string): Promise<SeededOrg> {
  const org = await seedOrg(owner, label);
  await owner.db
    .update(organizations)
    .set({ legalName: `PLOMBERIE ${label}`, addressLine1: "12 RUE DES LILAS", postalCode: "97400", city: "SAINT-DENIS", siret: "73282932000074", legalFormCode: "1000" })
    .where(eq(organizations.id, org.orgId));
  await owner.db.insert(organizationTaxSettings).values({
    organizationId: org.orgId,
    territory: "FR_METRO",
    isMicro: false,
    microActivity: null,
    cfpCategory: null,
    vlOption: null,
    activityStart: null,
    chargesVat: "YES",
    confirmedRates: [],
    confirmedBy: org.adminId,
  });
  const png = Buffer.alloc(64, 7);
  await owner.db.insert(leaderSignatures).values({ organizationId: org.orgId, userId: org.adminId, imagePng: png, source: "DRAWN", sha256: createHash("sha256").update(png).digest("hex") });
  return org;
}

/** PDF factice et reproductible (contient le numéro et le total). */
export const fakeQuotePdf = async (f: FrozenQuote, png: Uint8Array): Promise<Uint8Array> => new TextEncoder().encode(`%PDF-1.7 ${f.number} ${f.totalTtcCents} ${png.length} `.padEnd(200, "x"));

/** Devis signé d'une ligne (189 € HT, TVA normale), pour un client donné. Entreprise préparée par `seedQuoteReadyOrg`. */
export async function seedSignedQuote(app: DbHandle, org: SeededOrg, o: { clientEmail?: string | null; now?: Date; catalogItemIds?: string[] } = {}): Promise<{ quoteId: string; clientId: string; number: string; sha256: string }> {
  const ctx = { orgId: org.orgId, userId: org.adminId, role: "ADMIN" as const };
  return withOrgContext(app.db, ctx, async (tx) => {
    const client = await createClient(tx, { name: "Mme Payet", email: o.clientEmail ?? null, phone: null, addressLine1: "1 chemin", addressLine2: null, postalCode: "97410", city: "Saint-Pierre" }, org.adminId);
    const draft = await createDraft(
      tx,
      { clientId: client.id, site: null, note: null, validityDays: 30, depositBp: null, lines: (o.catalogItemIds ?? [null]).map((catalogItemId) => ({ catalogItemId, label: "Radiateur 1500 W", unit: "PIECE" as const, qtyMilli: 1000, unitPriceCents: 18_900, vatCategory: "NORMAL" as const })) },
      org.adminId,
    );
    if ("error" in draft) throw new Error(draft.error);
    const now = o.now ?? new Date("2026-12-13T10:00:00Z");
    const seen = await getQuote(tx, draft.id, now.toISOString().slice(0, 10));
    const signed = await signQuote(tx, draft.id, { now, buildPdf: fakeQuotePdf, seen: { updatedAt: seen?.updatedAt ?? "", totalTtcCents: seen?.totalTtcCents ?? 0 } });
    if ("error" in signed) throw new Error(signed.error);
    return { quoteId: draft.id, clientId: client.id, number: signed.number, sha256: signed.sha256 };
  });
}

/**
 * Facture émise minimale (prestation 90 € HT, TVA 20 %, 108 € TTC), faite comme le serveur (T2.5).
 * `issuedOn` et `dueOn` réglables pour placer l'échéance où le test le veut.
 */
export async function seedIssuedInvoice(
  app: DbHandle,
  o: SeededOrg,
  opt: { issuedOn?: string; dueOn?: string; clientEmail?: string | null; pdf?: Buffer; sha256?: string; clientKind?: "PARTICULIER" | "PROFESSIONNEL" | null } = {},
): Promise<{ invoiceId: string; clientId: string; number: string }> {
  const q = await seedSignedQuote(app, o, { clientEmail: opt.clientEmail === undefined ? "client@exemple.fr" : opt.clientEmail });
  const issuedOn = opt.issuedOn ?? "2026-12-14";
  const dueOn = opt.dueOn ?? "2027-01-13";
  const year = Number(issuedOn.slice(0, 4));
  const pdf = opt.pdf ?? Buffer.from("%PDF-1.7 ".padEnd(200, "x"));
  const sha = opt.sha256 ?? createHash("sha256").update(pdf).digest("hex");
  return withOrgContext(app.db, { orgId: o.orgId, userId: o.adminId, role: "ADMIN" }, async (tx) => {
    const id = (
      await tx.execute<{ id: string }>(sql`insert into invoices (organization_id, kind, client_id, payment_days, operation_date, created_by)
        values (${o.orgId}, 'FACTURE', ${q.clientId}, 30, ${issuedOn}, ${o.adminId}) returning id`)
    )[0]!.id;
    await tx.execute(sql`insert into invoice_lines (organization_id, invoice_id, position, label, unit, qty_milli, unit_price_cents, vat_category, nature)
      values (${o.orgId}, ${id}, 0, 'Pose', 'HEURE', 1000, 9000, 'NORMAL', 'SERVICE')`);
    const c = await tx.execute<{ seq: number }>(sql`insert into invoice_counters (organization_id, series, year, last_seq) values (${o.orgId}, 'F', ${year}, 1)
      on conflict (organization_id, series, year) do update set last_seq = invoice_counters.last_seq + 1 returning last_seq as seq`);
    const seq = c[0]!.seq;
    const number = `F-${year}-${String(seq).padStart(4, "0")}`;
    await tx.execute(sql`update invoice_lines set vat_bp = 2000, line_total_cents = 9000 where invoice_id = ${id}`);
    await tx.execute(sql`insert into invoice_vat_totals (organization_id, invoice_id, vat_bp, base_cents, vat_cents) values (${o.orgId}, ${id}, 2000, 9000, 1800)`);
    await tx.execute(sql`insert into invoice_documents (organization_id, invoice_id, pdf, sha256) values (${o.orgId}, ${id}, ${pdf}, ${sha})`);
    await tx.execute(sql`update invoices set status = 'EMISE', series = 'F', year = ${year}, seq = ${seq}, number = ${number}, issued_on = ${issuedOn},
      due_on = ${dueOn}, operation_nature = 'SERVICES', charges_vat = true, total_ht_cents = 9000, total_vat_cents = 1800, total_ttc_cents = 10800,
      company_snapshot = '{"x":1}'::jsonb, client_snapshot = ${JSON.stringify({ name: "Mme Payet", kind: opt.clientKind === undefined ? "PROFESSIONNEL" : opt.clientKind })}::jsonb, mentions_snapshot = '{"vatOnDebits":null}'::jsonb, issued_by = ${o.adminId}, issued_at = now(), updated_at = now() where id = ${id}`);
    return { invoiceId: id, clientId: q.clientId, number };
  });
}

/** La facture est partie au client par email : action INVOICE_EMAIL validée puis terminée (T2.5). */
export async function markInvoiceEmailed(app: DbHandle, o: SeededOrg, invoiceId: string, number: string): Promise<void> {
  const payload = { invoiceId, invoiceNumber: number, pdfSha256: "a".repeat(64), totalTtcCents: 10800, to: "client@exemple.fr", subject: "Facture", text: "Bonjour" };
  const admin = { orgId: o.orgId, userId: o.adminId, role: "ADMIN" as const };
  const { id } = await withOrgContext(app.db, admin, (tx) => createPendingAction(tx, { orgId: o.orgId, kind: "INVOICE_EMAIL", payload, source: "dirigeant" }));
  const approvalId = crypto.randomUUID();
  await withOrgContext(app.db, admin, (tx) => approvePendingAction(tx, { id, userId: o.adminId, payloadSha256: payloadSha256("INVOICE_EMAIL", payload), now: new Date("2020-01-01T00:00:00Z"), approvalId }));
  await withOrgContext(app.db, { orgId: o.orgId, role: "SYSTEM" }, async (tx) => {
    await claimPendingAction(tx, { id, approvalId, now: new Date("2020-01-01T00:00:10Z") });
    await finishPendingAction(tx, { id, outcome: null });
  });
}
export * from "./conservation-test-support.js";
