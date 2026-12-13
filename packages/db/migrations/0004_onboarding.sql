CREATE TYPE "public"."charges_vat" AS ENUM('YES', 'NO');--> statement-breakpoint
CREATE TYPE "public"."identity_source" AS ENUM('SIRENE', 'MANUAL');--> statement-breakpoint
CREATE TYPE "public"."naf_nomenclature" AS ENUM('NAFRev2', 'NAF2025');--> statement-breakpoint
CREATE TYPE "public"."trade_pack" AS ENUM('CHANTIER', 'INTERVENTION', 'COMMANDE', 'DOSSIER');--> statement-breakpoint
CREATE TABLE "company_memory" (
	"organization_id" uuid NOT NULL,
	"schema_version" integer DEFAULT 1 NOT NULL,
	"data" jsonb NOT NULL,
	"updated_by" uuid NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "company_memory_pk" PRIMARY KEY("organization_id"),
	CONSTRAINT "company_memory_object" CHECK (jsonb_typeof("company_memory"."data") = 'object')
);
--> statement-breakpoint
CREATE TABLE "organization_tax_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"territory" "territory" NOT NULL,
	"is_micro" boolean NOT NULL,
	"micro_activity" "tax_activity_type",
	"cfp_category" "tax_activity_type",
	"vl_option" boolean,
	"activity_start" date,
	"charges_vat" charges_vat NOT NULL,
	"confirmed_rates" jsonb NOT NULL,
	"confirmed_by" uuid NOT NULL,
	"confirmed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tax_settings_micro_consistent" CHECK (CASE WHEN "organization_tax_settings"."is_micro" THEN "organization_tax_settings"."micro_activity" IN ('VENTE', 'SERVICES_BIC', 'LIBERAL_BNC', 'LIBERAL_CIPAV') AND "organization_tax_settings"."cfp_category" IN ('ARTISAN', 'COMMERCANT', 'LIBERAL') AND "organization_tax_settings"."vl_option" IS NOT NULL
          ELSE "organization_tax_settings"."micro_activity" IS NULL AND "organization_tax_settings"."cfp_category" IS NULL AND "organization_tax_settings"."vl_option" IS NULL END),
	CONSTRAINT "tax_settings_rates_array" CHECK (jsonb_typeof("organization_tax_settings"."confirmed_rates") = 'array')
);
--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "siret" text;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "legal_name" text;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "address_line1" text;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "address_line2" text;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "postal_code" text;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "city" text;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "legal_form_code" text;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "naf_code" text;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "naf_nomenclature" "naf_nomenclature";--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "identity_source" "identity_source";--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "identity_confirmed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "trade_pack" "trade_pack";--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "has_accountant" boolean;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "taxes_deferred_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "memory_deferred_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "onboarding_completed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "company_memory" ADD CONSTRAINT "company_memory_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "company_memory" ADD CONSTRAINT "company_memory_user_same_org_fk" FOREIGN KEY ("organization_id","updated_by") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_tax_settings" ADD CONSTRAINT "organization_tax_settings_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_tax_settings" ADD CONSTRAINT "tax_settings_user_same_org_fk" FOREIGN KEY ("organization_id","confirmed_by") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "tax_settings_org_latest_idx" ON "organization_tax_settings" USING btree ("organization_id","confirmed_at" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_siret_format" CHECK ("organizations"."siret" ~ '^[0-9]{14}$');--> statement-breakpoint
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_postal_code_format" CHECK ("organizations"."postal_code" ~ '^[0-9]{5}$');--> statement-breakpoint
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_legal_form_format" CHECK ("organizations"."legal_form_code" ~ '^[0-9]{4}$');--> statement-breakpoint
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_naf_format" CHECK ("organizations"."naf_code" ~ '^[0-9]{2}\.?[0-9]{2}[A-Z]$');--> statement-breakpoint
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_text_lengths" CHECK (char_length("organizations"."legal_name") <= 200 AND char_length("organizations"."address_line1") <= 200 AND char_length("organizations"."address_line2") <= 200 AND char_length("organizations"."city") <= 100);--> statement-breakpoint
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_naf_pair" CHECK (("organizations"."naf_code" IS NULL) = ("organizations"."naf_nomenclature" IS NULL));--> statement-breakpoint
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_identity_complete" CHECK ("organizations"."identity_confirmed_at" IS NULL OR ("organizations"."legal_name" IS NOT NULL AND "organizations"."address_line1" IS NOT NULL AND "organizations"."postal_code" IS NOT NULL AND "organizations"."city" IS NOT NULL AND "organizations"."legal_form_code" IS NOT NULL AND "organizations"."identity_source" IS NOT NULL));--> statement-breakpoint
-- T1.1 : droits de l'API (`timbak_app`) et cloisonnement (CLAUDE.md §3 règle 1, ADR-009, ADR-021).
-- Les confirmations de taux s'ajoutent seulement : ni UPDATE ni DELETE pour l'API.
GRANT SELECT, INSERT ON organization_tax_settings TO timbak_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON company_memory TO timbak_app;
--> statement-breakpoint
ALTER TABLE organization_tax_settings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE organization_tax_settings FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY org_isolation ON organization_tax_settings FOR ALL TO timbak_app
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE company_memory ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE company_memory FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY org_isolation ON company_memory FOR ALL TO timbak_app
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid);
--> statement-breakpoint
-- Ajout seulement, même pour le propriétaire : une nouvelle confirmation ajoute une ligne, l'historique reste.
CREATE FUNCTION organization_tax_settings_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Une confirmation de taux ne se modifie pas : en ajouter une nouvelle.';
END
$$;
--> statement-breakpoint
CREATE TRIGGER organization_tax_settings_no_update_delete BEFORE UPDATE OR DELETE ON organization_tax_settings
  FOR EACH ROW EXECUTE FUNCTION organization_tax_settings_append_only();
--> statement-breakpoint
CREATE TRIGGER organization_tax_settings_no_truncate BEFORE TRUNCATE ON organization_tax_settings
  FOR EACH STATEMENT EXECUTE FUNCTION organization_tax_settings_append_only();
--> statement-breakpoint
ALTER TABLE organization_tax_settings ENABLE ALWAYS TRIGGER organization_tax_settings_no_update_delete;
--> statement-breakpoint
ALTER TABLE organization_tax_settings ENABLE ALWAYS TRIGGER organization_tax_settings_no_truncate;
