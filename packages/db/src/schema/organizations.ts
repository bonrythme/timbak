import { IDENTITY_SOURCES, NAF_NOMENCLATURES, TRADE_PACKS } from "@timbak/shared";
import { sql } from "drizzle-orm";
import { boolean, check, pgEnum, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

export const nafNomenclature = pgEnum("naf_nomenclature", NAF_NOMENCLATURES);
export const identitySource = pgEnum("identity_source", IDENTITY_SOURCES);
export const tradePack = pgEnum("trade_pack", TRADE_PACKS);

/**
 * Une entreprise cliente de Timbak. Cloisonnée par RLS sur `id`.
 * Identité, métier et réponses du parcours d'inscription (T1.1, ADR-021). Le SIRET n'est pas unique :
 * une contrainte trahirait l'existence d'une autre entreprise cliente (§ 4.1 de la conception).
 */
export const organizations = pgTable(
  "organizations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    siret: text("siret"),
    legalName: text("legal_name"),
    addressLine1: text("address_line1"),
    addressLine2: text("address_line2"),
    postalCode: text("postal_code"),
    city: text("city"),
    legalFormCode: text("legal_form_code"),
    nafCode: text("naf_code"),
    nafNomenclature: nafNomenclature("naf_nomenclature"),
    identitySource: identitySource("identity_source"),
    identityConfirmedAt: timestamp("identity_confirmed_at", { withTimezone: true }),
    tradePack: tradePack("trade_pack"),
    hasAccountant: boolean("has_accountant"),
    taxesDeferredAt: timestamp("taxes_deferred_at", { withTimezone: true }),
    memoryDeferredAt: timestamp("memory_deferred_at", { withTimezone: true }),
    signatureDeferredAt: timestamp("signature_deferred_at", { withTimezone: true }),
    onboardingCompletedAt: timestamp("onboarding_completed_at", { withTimezone: true }),
  },
  (t) => [
    check("organizations_siret_format", sql`${t.siret} ~ '^[0-9]{14}$'`),
    check("organizations_postal_code_format", sql`${t.postalCode} ~ '^[0-9]{5}$'`),
    check("organizations_legal_form_format", sql`${t.legalFormCode} ~ '^[0-9]{4}$'`),
    check("organizations_naf_format", sql`${t.nafCode} ~ '^[0-9]{2}\\.?[0-9]{2}[A-Z]$'`),
    check(
      "organizations_text_lengths",
      sql`char_length(${t.legalName}) <= 200 AND char_length(${t.addressLine1}) <= 200 AND char_length(${t.addressLine2}) <= 200 AND char_length(${t.city}) <= 100`,
    ),
    check("organizations_naf_pair", sql`(${t.nafCode} IS NULL) = (${t.nafNomenclature} IS NULL)`),
    check(
      "organizations_identity_complete",
      sql`${t.identityConfirmedAt} IS NULL OR (${t.legalName} IS NOT NULL AND ${t.addressLine1} IS NOT NULL AND ${t.postalCode} IS NOT NULL AND ${t.city} IS NOT NULL AND ${t.legalFormCode} IS NOT NULL AND ${t.identitySource} IS NOT NULL)`,
    ),
  ],
);
