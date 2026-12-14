CREATE TABLE "einvoice_invoice_data" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"frozen" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "einvoice_invoice_data_size" CHECK (octet_length("einvoice_invoice_data"."frozen"::text) BETWEEN 2 AND 1048576)
);
--> statement-breakpoint
ALTER TABLE "einvoice_invoice_data" ADD CONSTRAINT "einvoice_invoice_data_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "einvoice_invoice_data" ADD CONSTRAINT "einvoice_invoice_data_invoice_same_org_fk" FOREIGN KEY ("organization_id","invoice_id") REFERENCES "public"."invoices"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "einvoice_invoice_data_invoice_uq" ON "einvoice_invoice_data" USING btree ("invoice_id");--> statement-breakpoint
-- T2.4 étape 3b (ADR-033) : copie figée d'une facture émise, pour le dépôt. Dirigeant (émission) ou tâche de fond (dépôt).
GRANT SELECT, INSERT ON einvoice_invoice_data TO timbak_app;--> statement-breakpoint
ALTER TABLE einvoice_invoice_data ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE einvoice_invoice_data FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY org_admin_or_system ON einvoice_invoice_data FOR ALL TO timbak_app
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) IN ('ADMIN', 'SYSTEM'))
  WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) IN ('ADMIN', 'SYSTEM'));--> statement-breakpoint
CREATE TRIGGER einvoice_invoice_data_no_truncate BEFORE TRUNCATE ON einvoice_invoice_data FOR EACH STATEMENT EXECUTE FUNCTION quotes_append_only();--> statement-breakpoint
ALTER TABLE einvoice_invoice_data ENABLE ALWAYS TRIGGER einvoice_invoice_data_no_truncate;--> statement-breakpoint
CREATE TRIGGER einvoice_invoice_data_no_change BEFORE UPDATE OR DELETE ON einvoice_invoice_data FOR EACH ROW EXECUTE FUNCTION quotes_append_only();--> statement-breakpoint
ALTER TABLE einvoice_invoice_data ENABLE ALWAYS TRIGGER einvoice_invoice_data_no_change;
