ALTER TYPE "public"."pending_action_kind" ADD VALUE 'DOCUMENT_EMAIL';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'EXTERNAL_DOCUMENT_SIGNED';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'DOCUMENT_EMAILED';--> statement-breakpoint
CREATE TABLE "external_document_files" (
	"version_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"content" "bytea",
	"purged_at" timestamp with time zone,
	CONSTRAINT "external_document_files_pk" PRIMARY KEY("version_id"),
	CONSTRAINT "external_document_files_size" CHECK ("external_document_files"."content" IS NULL OR octet_length("external_document_files"."content") BETWEEN 1 AND 20971520),
	CONSTRAINT "external_document_files_purged" CHECK (("external_document_files"."content" IS NULL) = ("external_document_files"."purged_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "external_document_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"seq" smallint NOT NULL,
	"base_seq" smallint,
	"sha256" text NOT NULL,
	"byte_size" integer NOT NULL,
	"placements" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"signature_sha256" text,
	"signed_by" uuid,
	"signed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "external_document_versions_seq" CHECK ("external_document_versions"."seq" BETWEEN 0 AND 20 AND ("external_document_versions"."base_seq" IS NULL OR "external_document_versions"."base_seq" BETWEEN 0 AND "external_document_versions"."seq" - 1)),
	CONSTRAINT "external_document_versions_sha256" CHECK ("external_document_versions"."sha256" ~ '^[0-9a-f]{64}$' AND ("external_document_versions"."signature_sha256" IS NULL OR "external_document_versions"."signature_sha256" ~ '^[0-9a-f]{64}$')),
	CONSTRAINT "external_document_versions_size" CHECK ("external_document_versions"."byte_size" BETWEEN 1 AND 20971520),
	CONSTRAINT "external_document_versions_signed" CHECK (("external_document_versions"."seq" = 0 AND "external_document_versions"."base_seq" IS NULL AND "external_document_versions"."signed_by" IS NULL AND "external_document_versions"."signed_at" IS NULL AND "external_document_versions"."signature_sha256" IS NULL AND jsonb_array_length("external_document_versions"."placements") = 0)
       OR ("external_document_versions"."seq" > 0 AND "external_document_versions"."base_seq" IS NOT NULL AND "external_document_versions"."signed_by" IS NOT NULL AND "external_document_versions"."signed_at" IS NOT NULL AND "external_document_versions"."signature_sha256" IS NOT NULL AND jsonb_array_length("external_document_versions"."placements") BETWEEN 1 AND 50))
);
--> statement-breakpoint
CREATE TABLE "external_documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"title" text NOT NULL,
	"client_id" uuid,
	"state" text DEFAULT 'IMPORTE' NOT NULL,
	"page_count" smallint NOT NULL,
	"has_prior_signature" boolean DEFAULT false NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "external_documents_title" CHECK (char_length("external_documents"."title") BETWEEN 1 AND 120 AND "external_documents"."title" !~ '[[:cntrl:]]'),
	CONSTRAINT "external_documents_state" CHECK ("external_documents"."state" IN ('IMPORTE', 'SIGNE')),
	CONSTRAINT "external_documents_pages" CHECK ("external_documents"."page_count" BETWEEN 1 AND 50)
);
--> statement-breakpoint
ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_entity";--> statement-breakpoint
ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_sha256";--> statement-breakpoint
ALTER TABLE "audit_logs" ADD COLUMN "base_sha256" text;--> statement-breakpoint
CREATE UNIQUE INDEX "external_document_versions_doc_seq_uq" ON "external_document_versions" USING btree ("document_id","seq");--> statement-breakpoint
CREATE UNIQUE INDEX "external_document_versions_org_id_uq" ON "external_document_versions" USING btree ("organization_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "external_documents_org_id_uq" ON "external_documents" USING btree ("organization_id","id");--> statement-breakpoint
CREATE INDEX "external_documents_org_created_idx" ON "external_documents" USING btree ("organization_id","created_at");--> statement-breakpoint
ALTER TABLE "external_document_files" ADD CONSTRAINT "external_document_files_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "external_document_files" ADD CONSTRAINT "external_document_files_version_same_org_fk" FOREIGN KEY ("organization_id","version_id") REFERENCES "public"."external_document_versions"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "external_document_versions" ADD CONSTRAINT "external_document_versions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "external_document_versions" ADD CONSTRAINT "external_document_versions_doc_same_org_fk" FOREIGN KEY ("organization_id","document_id") REFERENCES "public"."external_documents"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "external_document_versions" ADD CONSTRAINT "external_document_versions_signer_same_org_fk" FOREIGN KEY ("organization_id","signed_by") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "external_documents" ADD CONSTRAINT "external_documents_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "external_documents" ADD CONSTRAINT "external_documents_client_same_org_fk" FOREIGN KEY ("organization_id","client_id") REFERENCES "public"."clients"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "external_documents" ADD CONSTRAINT "external_documents_creator_same_org_fk" FOREIGN KEY ("organization_id","created_by") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_external_signed" CHECK ("audit_logs"."action"::text <> 'EXTERNAL_DOCUMENT_SIGNED' OR ("audit_logs"."sha256" IS NOT NULL AND "audit_logs"."base_sha256" IS NOT NULL AND "audit_logs"."user_id" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_entity" CHECK ("audit_logs"."entity_type" IN ('QUOTE', 'INVOICE', 'INVOICE_PAYMENT', 'BANK_IMPORT', 'BANK_MATCH', 'EINVOICE_CONNECTION', 'RECEIVED_INVOICE', 'EINVOICE_REPORT', 'EXTERNAL_DOCUMENT'));--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_sha256" CHECK (("audit_logs"."sha256" IS NULL OR "audit_logs"."sha256" ~ '^[0-9a-f]{64}$') AND ("audit_logs"."base_sha256" IS NULL OR "audit_logs"."base_sha256" ~ '^[0-9a-f]{64}$'));--> statement-breakpoint
-- T3.3 étape 1 (ADR-041) : droits de l'API. Documents : pas de suppression, seuls le nom, le client, l'état et le
-- rangement changent ; versions : ajout seulement ; octets : ajout et lecture, effacement par la purge (SYSTEM) seulement.
GRANT SELECT, INSERT ON external_documents TO timbak_app;--> statement-breakpoint
GRANT UPDATE (title, client_id, state, updated_at, archived_at) ON external_documents TO timbak_app;--> statement-breakpoint
GRANT SELECT, INSERT ON external_document_versions TO timbak_app;--> statement-breakpoint
GRANT SELECT, INSERT ON external_document_files TO timbak_app;--> statement-breakpoint
GRANT UPDATE (content, purged_at) ON external_document_files TO timbak_app;--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['external_documents', 'external_document_versions', 'external_document_files'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION quotes_append_only()', t || '_no_truncate', t);
    EXECUTE format('ALTER TABLE %I ENABLE ALWAYS TRIGGER %I', t, t || '_no_truncate');
    -- Dirigeant et tâches de fond de l'entreprise seulement : le salarié n'a aucune ligne (CLAUDE.md § 3 règle 2).
    EXECUTE format($p$CREATE POLICY org_admin_or_system ON %I FOR ALL TO timbak_app
      USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) IN ('ADMIN', 'SYSTEM'))
      WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) IN ('ADMIN', 'SYSTEM'))$p$, t);
  END LOOP;
END
$$;--> statement-breakpoint
CREATE TRIGGER external_document_versions_no_change BEFORE UPDATE OR DELETE ON external_document_versions FOR EACH ROW EXECUTE FUNCTION quotes_append_only();--> statement-breakpoint
ALTER TABLE external_document_versions ENABLE ALWAYS TRIGGER external_document_versions_no_change;--> statement-breakpoint
CREATE TRIGGER external_documents_no_delete BEFORE DELETE ON external_documents FOR EACH ROW EXECUTE FUNCTION quotes_append_only();--> statement-breakpoint
ALTER TABLE external_documents ENABLE ALWAYS TRIGGER external_documents_no_delete;--> statement-breakpoint
-- Octets : jamais supprimés ; une seule modification possible, l'effacement par la purge (SYSTEM), ligne gardée.
-- Prépare la purge de T4.3 (ADR-013) sans avoir à défaire ce verrou.
CREATE FUNCTION external_document_files_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'external_document_files : jamais supprimé (effacement des octets par la purge seulement)';
  END IF;
  IF NEW.version_id IS DISTINCT FROM OLD.version_id OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
     OR OLD.content IS NULL OR NEW.content IS NOT NULL OR NEW.purged_at IS NULL
     OR current_setting('app.role', true) IS DISTINCT FROM 'SYSTEM' THEN
    RAISE EXCEPTION 'external_document_files : seule la purge efface les octets';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER external_document_files_guard BEFORE UPDATE OR DELETE ON external_document_files FOR EACH ROW EXECUTE FUNCTION external_document_files_guard();--> statement-breakpoint
ALTER TABLE external_document_files ENABLE ALWAYS TRIGGER external_document_files_guard;
