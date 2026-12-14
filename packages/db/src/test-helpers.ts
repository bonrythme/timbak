import { createHash } from "node:crypto";
import type { FrozenQuote } from "@timbak/shared";
import { eq, sql } from "drizzle-orm";
import { createDb, type DbHandle } from "./client.js";
import { withOrgContext } from "./org-context.js";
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
export async function seedSignedQuote(app: DbHandle, org: SeededOrg, o: { clientEmail?: string | null; now?: Date } = {}): Promise<{ quoteId: string; clientId: string; number: string; sha256: string }> {
  const ctx = { orgId: org.orgId, userId: org.adminId, role: "ADMIN" as const };
  return withOrgContext(app.db, ctx, async (tx) => {
    const client = await createClient(tx, { name: "Mme Payet", email: o.clientEmail ?? null, phone: null, addressLine1: "1 chemin", addressLine2: null, postalCode: "97410", city: "Saint-Pierre" }, org.adminId);
    const draft = await createDraft(
      tx,
      { clientId: client.id, site: null, note: null, validityDays: 30, depositBp: null, lines: [{ catalogItemId: null, label: "Radiateur 1500 W", unit: "PIECE", qtyMilli: 1000, unitPriceCents: 18_900, vatCategory: "NORMAL" }] },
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
