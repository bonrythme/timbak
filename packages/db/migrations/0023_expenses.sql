CREATE TYPE "public"."expense_category" AS ENUM('MATERIAUX', 'SOUS_TRAITANCE', 'VEHICULE', 'OUTILLAGE', 'LOCAL', 'ASSURANCES', 'TELEPHONE', 'LOGICIELS', 'BANQUE', 'PUBLICITE', 'COMPTABLE', 'SALAIRES', 'FOURNITURES', 'AUTRES', 'PAS_UN_FRAIS');--> statement-breakpoint
CREATE TYPE "public"."expense_not_reason" AS ENUM('COTISATIONS_IMPOTS', 'REMUNERATION_PERSO', 'VIREMENT_INTERNE', 'DEJA_COMPTE', 'AUTRE');--> statement-breakpoint
CREATE TYPE "public"."expense_source" AS ENUM('RECUE', 'BANQUE', 'SAISIE');--> statement-breakpoint
CREATE TYPE "public"."expense_suggested_by" AS ENUM('FOURNISSEUR', 'MOTS', 'AUCUN');--> statement-breakpoint
CREATE TYPE "public"."expense_vat_mode" AS ENUM('FACTURE', 'TAUX', 'MONTANT', 'SANS_TVA', 'NON_RECUPERABLE', 'INCONNUE');--> statement-breakpoint
CREATE TABLE "expense_classifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"source" "expense_source" NOT NULL,
	"received_invoice_id" uuid,
	"bank_line_id" uuid,
	"expense_entry_id" uuid,
	"category" "expense_category" NOT NULL,
	"not_expense_reason" "expense_not_reason",
	"vat_mode" "expense_vat_mode",
	"vat_rate_bp" integer,
	"vat_cents" bigint,
	"amount_ttc_cents" bigint,
	"amount_ht_cents" bigint,
	"suggested_by" "expense_suggested_by" NOT NULL,
	"updated_by" uuid NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "expense_classifications_source" CHECK (CASE "expense_classifications"."source"
        WHEN 'RECUE' THEN "expense_classifications"."received_invoice_id" IS NOT NULL AND "expense_classifications"."bank_line_id" IS NULL AND "expense_classifications"."expense_entry_id" IS NULL
        WHEN 'BANQUE' THEN "expense_classifications"."bank_line_id" IS NOT NULL AND "expense_classifications"."received_invoice_id" IS NULL AND "expense_classifications"."expense_entry_id" IS NULL
        ELSE "expense_classifications"."expense_entry_id" IS NOT NULL AND "expense_classifications"."received_invoice_id" IS NULL AND "expense_classifications"."bank_line_id" IS NULL END),
	CONSTRAINT "expense_classifications_reason" CHECK (("expense_classifications"."category" = 'PAS_UN_FRAIS') = ("expense_classifications"."not_expense_reason" IS NOT NULL)),
	CONSTRAINT "expense_classifications_vat" CHECK (("expense_classifications"."vat_mode" IS DISTINCT FROM 'FACTURE' OR "expense_classifications"."source" = 'RECUE')
        AND (("expense_classifications"."vat_mode" = 'TAUX') = ("expense_classifications"."vat_rate_bp" IS NOT NULL))
        AND (("expense_classifications"."vat_mode" = 'MONTANT') = ("expense_classifications"."vat_cents" IS NOT NULL))
        AND ("expense_classifications"."vat_rate_bp" IS NULL OR "expense_classifications"."vat_rate_bp" BETWEEN 1 AND 10000)
        AND ("expense_classifications"."vat_cents" IS NULL OR "expense_classifications"."vat_cents" BETWEEN 0 AND 10000000000)),
	CONSTRAINT "expense_classifications_amounts" CHECK (("expense_classifications"."amount_ttc_cents" IS NULL OR "expense_classifications"."source" = 'RECUE')
        AND ("expense_classifications"."amount_ht_cents" IS NULL OR "expense_classifications"."amount_ttc_cents" IS NOT NULL)
        AND ("expense_classifications"."amount_ttc_cents" IS NULL OR "expense_classifications"."amount_ttc_cents" BETWEEN 0 AND 10000000000)
        AND ("expense_classifications"."amount_ht_cents" IS NULL OR ("expense_classifications"."amount_ht_cents" BETWEEN 0 AND 10000000000 AND "expense_classifications"."amount_ht_cents" <= "expense_classifications"."amount_ttc_cents")))
);
--> statement-breakpoint
CREATE TABLE "expense_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"spent_on" date NOT NULL,
	"supplier" text NOT NULL,
	"label" text,
	"amount_ttc_cents" bigint NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "expense_entries_texts" CHECK (char_length("expense_entries"."supplier") BETWEEN 1 AND 120 AND "expense_entries"."supplier" !~ '[[:cntrl:]]' AND ("expense_entries"."label" IS NULL OR (char_length("expense_entries"."label") BETWEEN 1 AND 200 AND "expense_entries"."label" !~ '[[:cntrl:]]'))),
	CONSTRAINT "expense_entries_amount" CHECK ("expense_entries"."amount_ttc_cents" BETWEEN 1 AND 10000000000)
);
--> statement-breakpoint
CREATE TABLE "expense_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"bank_line_id" uuid NOT NULL,
	"received_invoice_id" uuid,
	"expense_entry_id" uuid,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "expense_links_one_doc" CHECK (("expense_links"."received_invoice_id" IS NULL) <> ("expense_links"."expense_entry_id" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "expense_classifications" ADD CONSTRAINT "expense_classifications_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_classifications" ADD CONSTRAINT "expense_classifications_received_same_org_fk" FOREIGN KEY ("organization_id","received_invoice_id") REFERENCES "public"."received_invoices"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_classifications" ADD CONSTRAINT "expense_classifications_bank_same_org_fk" FOREIGN KEY ("organization_id","bank_line_id") REFERENCES "public"."bank_lines"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_classifications" ADD CONSTRAINT "expense_classifications_user_same_org_fk" FOREIGN KEY ("organization_id","updated_by") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_entries" ADD CONSTRAINT "expense_entries_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_entries" ADD CONSTRAINT "expense_entries_creator_same_org_fk" FOREIGN KEY ("organization_id","created_by") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_links" ADD CONSTRAINT "expense_links_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_links" ADD CONSTRAINT "expense_links_bank_same_org_fk" FOREIGN KEY ("organization_id","bank_line_id") REFERENCES "public"."bank_lines"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_links" ADD CONSTRAINT "expense_links_received_same_org_fk" FOREIGN KEY ("organization_id","received_invoice_id") REFERENCES "public"."received_invoices"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_links" ADD CONSTRAINT "expense_links_creator_same_org_fk" FOREIGN KEY ("organization_id","created_by") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "expense_classifications_org_id_uq" ON "expense_classifications" USING btree ("organization_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "expense_classifications_received_uq" ON "expense_classifications" USING btree ("organization_id","received_invoice_id");--> statement-breakpoint
CREATE UNIQUE INDEX "expense_classifications_bank_uq" ON "expense_classifications" USING btree ("organization_id","bank_line_id");--> statement-breakpoint
CREATE UNIQUE INDEX "expense_classifications_entry_uq" ON "expense_classifications" USING btree ("organization_id","expense_entry_id");--> statement-breakpoint
CREATE UNIQUE INDEX "expense_entries_org_id_uq" ON "expense_entries" USING btree ("organization_id","id");--> statement-breakpoint
ALTER TABLE "expense_classifications" ADD CONSTRAINT "expense_classifications_entry_same_org_fk" FOREIGN KEY ("organization_id","expense_entry_id") REFERENCES "public"."expense_entries"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_links" ADD CONSTRAINT "expense_links_entry_same_org_fk" FOREIGN KEY ("organization_id","expense_entry_id") REFERENCES "public"."expense_entries"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "expense_entries_org_date_idx" ON "expense_entries" USING btree ("organization_id","spent_on");--> statement-breakpoint
CREATE UNIQUE INDEX "expense_links_org_id_uq" ON "expense_links" USING btree ("organization_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "expense_links_bank_uq" ON "expense_links" USING btree ("organization_id","bank_line_id");--> statement-breakpoint
CREATE UNIQUE INDEX "expense_links_received_uq" ON "expense_links" USING btree ("organization_id","received_invoice_id");--> statement-breakpoint
CREATE UNIQUE INDEX "expense_links_entry_uq" ON "expense_links" USING btree ("organization_id","expense_entry_id");--> statement-breakpoint
-- T2.6 étape 2 (ADR-037) : Mes frais, dirigeant seul. Saisie supprimée en douceur ; fiche modifiable ; lien supprimé pour délier.
GRANT SELECT, INSERT ON expense_entries, expense_classifications, expense_links TO timbak_app;--> statement-breakpoint
GRANT UPDATE (deleted_at) ON expense_entries TO timbak_app;--> statement-breakpoint
GRANT UPDATE (category, not_expense_reason, vat_mode, vat_rate_bp, vat_cents, amount_ttc_cents, amount_ht_cents, suggested_by, updated_by, updated_at) ON expense_classifications TO timbak_app;--> statement-breakpoint
GRANT DELETE ON expense_links TO timbak_app;--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['expense_entries', 'expense_classifications', 'expense_links'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY org_admin ON %I FOR ALL TO timbak_app
      USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) = 'ADMIN')
      WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) = 'ADMIN')$p$, t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION quotes_append_only()', t || '_no_truncate', t);
    EXECUTE format('ALTER TABLE %I ENABLE ALWAYS TRIGGER %I', t, t || '_no_truncate');
  END LOOP;
END
$$;
