CREATE TYPE "public"."audit_action" AS ENUM('QUOTE_SIGNED', 'QUOTE_ACCEPTED', 'QUOTE_REFUSED', 'QUOTE_CANCELLED', 'QUOTE_REPLACED');--> statement-breakpoint
CREATE TYPE "public"."quote_status" AS ENUM('BROUILLON', 'SIGNE', 'ACCEPTE', 'REFUSE', 'REMPLACE', 'ANNULE');--> statement-breakpoint
CREATE TABLE "audit_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"user_id" uuid,
	"action" "audit_action" NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" uuid NOT NULL,
	"sha256" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audit_logs_entity" CHECK ("audit_logs"."entity_type" IN ('QUOTE')),
	CONSTRAINT "audit_logs_sha256" CHECK ("audit_logs"."sha256" IS NULL OR "audit_logs"."sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "audit_logs_signed_has_hash" CHECK ("audit_logs"."action" <> 'QUOTE_SIGNED' OR ("audit_logs"."sha256" IS NOT NULL AND "audit_logs"."user_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "clients" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"email" text,
	"phone" text,
	"address_line1" text,
	"address_line2" text,
	"postal_code" text,
	"city" text,
	"archived_at" timestamp with time zone,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "clients_name" CHECK (char_length("clients"."name") BETWEEN 1 AND 120 AND "clients"."name" !~ '[[:cntrl:]]'),
	CONSTRAINT "clients_email" CHECK ("clients"."email" IS NULL OR (char_length("clients"."email") BETWEEN 3 AND 254 AND "clients"."email" ~ '^[^[:space:][:cntrl:]@]+@[^[:space:][:cntrl:]@]+$')),
	CONSTRAINT "clients_phone" CHECK ("clients"."phone" IS NULL OR (char_length("clients"."phone") BETWEEN 1 AND 20 AND "clients"."phone" !~ '[[:cntrl:]]')),
	CONSTRAINT "clients_address" CHECK (("clients"."address_line1" IS NULL OR (char_length("clients"."address_line1") BETWEEN 1 AND 120 AND "clients"."address_line1" !~ '[[:cntrl:]]')) AND ("clients"."address_line2" IS NULL OR (char_length("clients"."address_line2") BETWEEN 1 AND 120 AND "clients"."address_line2" !~ '[[:cntrl:]]')) AND ("clients"."postal_code" IS NULL OR (char_length("clients"."postal_code") BETWEEN 1 AND 10 AND "clients"."postal_code" !~ '[[:cntrl:]]')) AND ("clients"."city" IS NULL OR (char_length("clients"."city") BETWEEN 1 AND 80 AND "clients"."city" !~ '[[:cntrl:]]')))
);
--> statement-breakpoint
CREATE TABLE "quote_counters" (
	"organization_id" uuid NOT NULL,
	"year" integer NOT NULL,
	"last_seq" integer NOT NULL,
	CONSTRAINT "quote_counters_pk" PRIMARY KEY("organization_id","year"),
	CONSTRAINT "quote_counters_values" CHECK ("quote_counters"."year" BETWEEN 2000 AND 2999 AND "quote_counters"."last_seq" >= 1)
);
--> statement-breakpoint
CREATE TABLE "quote_documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"quote_id" uuid NOT NULL,
	"pdf" "bytea" NOT NULL,
	"sha256" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "quote_documents_size" CHECK (octet_length("quote_documents"."pdf") BETWEEN 100 AND 2097152),
	CONSTRAINT "quote_documents_sha256" CHECK ("quote_documents"."sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "quote_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"quote_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"catalog_item_id" uuid,
	"label" text NOT NULL,
	"unit" "stock_unit" NOT NULL,
	"qty_milli" bigint NOT NULL,
	"unit_price_cents" integer NOT NULL,
	"vat_category" "tax_activity_type" NOT NULL,
	"vat_bp" integer,
	"line_total_cents" bigint,
	CONSTRAINT "quote_lines_position" CHECK ("quote_lines"."position" BETWEEN 0 AND 199),
	CONSTRAINT "quote_lines_label" CHECK (char_length("quote_lines"."label") BETWEEN 1 AND 200 AND "quote_lines"."label" !~ '[[:cntrl:]]'),
	CONSTRAINT "quote_lines_qty" CHECK ("quote_lines"."qty_milli" BETWEEN 1 AND 1000000000 AND ("quote_lines"."unit" NOT IN ('PIECE', 'FORFAIT') OR "quote_lines"."qty_milli" % 1000 = 0)),
	CONSTRAINT "quote_lines_price" CHECK ("quote_lines"."unit_price_cents" BETWEEN 0 AND 100000000),
	CONSTRAINT "quote_lines_vat" CHECK ("quote_lines"."vat_category" IN ('NORMAL', 'INTERMEDIAIRE', 'REDUIT', 'PARTICULIER', 'DOM_1_75', 'DOM_1_05') AND ("quote_lines"."vat_bp" IS NULL OR "quote_lines"."vat_bp" BETWEEN 0 AND 10000)),
	CONSTRAINT "quote_lines_frozen" CHECK (("quote_lines"."vat_bp" IS NULL) = ("quote_lines"."line_total_cents" IS NULL) AND ("quote_lines"."line_total_cents" IS NULL OR "quote_lines"."line_total_cents" >= 0))
);
--> statement-breakpoint
CREATE TABLE "quote_settings" (
	"organization_id" uuid PRIMARY KEY NOT NULL,
	"validity_days" integer NOT NULL,
	"payment_terms" text NOT NULL,
	"deposit_bp" integer,
	"free_quote" boolean NOT NULL,
	"insurer_name" text,
	"insurance_policy" text,
	"insurance_area" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "quote_settings_validity" CHECK ("quote_settings"."validity_days" BETWEEN 1 AND 365),
	CONSTRAINT "quote_settings_deposit" CHECK ("quote_settings"."deposit_bp" IS NULL OR "quote_settings"."deposit_bp" BETWEEN 1 AND 10000),
	CONSTRAINT "quote_settings_terms" CHECK (char_length("quote_settings"."payment_terms") <= 300 AND "quote_settings"."payment_terms" !~ '[[:cntrl:]]'),
	CONSTRAINT "quote_settings_insurance" CHECK (("quote_settings"."insurer_name" IS NULL OR (char_length("quote_settings"."insurer_name") BETWEEN 1 AND 120 AND "quote_settings"."insurer_name" !~ '[[:cntrl:]]')) AND ("quote_settings"."insurance_policy" IS NULL OR (char_length("quote_settings"."insurance_policy") BETWEEN 1 AND 120 AND "quote_settings"."insurance_policy" !~ '[[:cntrl:]]')) AND ("quote_settings"."insurance_area" IS NULL OR (char_length("quote_settings"."insurance_area") BETWEEN 1 AND 120 AND "quote_settings"."insurance_area" !~ '[[:cntrl:]]')))
);
--> statement-breakpoint
CREATE TABLE "quote_vat_totals" (
	"organization_id" uuid NOT NULL,
	"quote_id" uuid NOT NULL,
	"vat_bp" integer NOT NULL,
	"base_cents" bigint NOT NULL,
	"vat_cents" bigint NOT NULL,
	CONSTRAINT "quote_vat_totals_pk" PRIMARY KEY("quote_id","vat_bp"),
	CONSTRAINT "quote_vat_totals_values" CHECK ("quote_vat_totals"."vat_bp" BETWEEN 0 AND 10000 AND "quote_vat_totals"."base_cents" >= 0 AND "quote_vat_totals"."vat_cents" >= 0)
);
--> statement-breakpoint
CREATE TABLE "quotes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"status" "quote_status" DEFAULT 'BROUILLON' NOT NULL,
	"client_id" uuid,
	"site" text,
	"note" text,
	"validity_days" integer NOT NULL,
	"deposit_bp" integer,
	"year" integer,
	"seq" integer,
	"number" text,
	"signed_at" timestamp with time zone,
	"signed_by" uuid,
	"signature_id" uuid,
	"valid_until" date,
	"charges_vat" boolean,
	"total_ht_cents" bigint,
	"total_vat_cents" bigint,
	"total_ttc_cents" bigint,
	"deposit_cents" bigint,
	"company_snapshot" jsonb,
	"client_snapshot" jsonb,
	"accepted_at" timestamp with time zone,
	"refused_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"replaced_by_quote_id" uuid,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "quotes_validity" CHECK ("quotes"."validity_days" BETWEEN 1 AND 365),
	CONSTRAINT "quotes_deposit" CHECK ("quotes"."deposit_bp" IS NULL OR "quotes"."deposit_bp" BETWEEN 1 AND 10000),
	CONSTRAINT "quotes_site" CHECK ("quotes"."site" IS NULL OR (char_length("quotes"."site") BETWEEN 1 AND 300 AND "quotes"."site" !~ '[\x01-\x09\x0b\x0c\x0e-\x1f\x7f-\x9f]')),
	CONSTRAINT "quotes_note" CHECK ("quotes"."note" IS NULL OR (char_length("quotes"."note") BETWEEN 1 AND 1000 AND "quotes"."note" !~ '[\x01-\x09\x0b\x0c\x0e-\x1f\x7f-\x9f]')),
	CONSTRAINT "quotes_signed_fields" CHECK (CASE WHEN "quotes"."status" = 'BROUILLON' THEN
            "quotes"."number" IS NULL AND "quotes"."signed_at" IS NULL AND "quotes"."total_ttc_cents" IS NULL AND "quotes"."company_snapshot" IS NULL
            AND "quotes"."year" IS NULL AND "quotes"."seq" IS NULL AND "quotes"."valid_until" IS NULL AND "quotes"."signed_by" IS NULL AND "quotes"."signature_id" IS NULL
          ELSE
            "quotes"."number" IS NOT NULL AND "quotes"."year" IS NOT NULL AND "quotes"."seq" >= 1 AND "quotes"."signed_at" IS NOT NULL AND "quotes"."signed_by" IS NOT NULL
            AND "quotes"."signature_id" IS NOT NULL AND "quotes"."valid_until" IS NOT NULL AND "quotes"."charges_vat" IS NOT NULL AND "quotes"."client_id" IS NOT NULL
            AND "quotes"."total_ht_cents" >= 0 AND "quotes"."total_vat_cents" >= 0 AND "quotes"."total_ttc_cents" = "quotes"."total_ht_cents" + "quotes"."total_vat_cents"
            AND "quotes"."total_ttc_cents" <= 10000000000 AND "quotes"."company_snapshot" IS NOT NULL AND "quotes"."client_snapshot" IS NOT NULL
            AND ("quotes"."deposit_bp" IS NULL) = ("quotes"."deposit_cents" IS NULL)
          END),
	CONSTRAINT "quotes_accepted" CHECK (("quotes"."accepted_at" IS NOT NULL) = ("quotes"."status" IN ('ACCEPTE', 'ANNULE'))),
	CONSTRAINT "quotes_refused" CHECK (("quotes"."refused_at" IS NOT NULL) = ("quotes"."status" = 'REFUSE')),
	CONSTRAINT "quotes_cancelled" CHECK (("quotes"."cancelled_at" IS NOT NULL) = ("quotes"."status" = 'ANNULE')),
	CONSTRAINT "quotes_replaced" CHECK (("quotes"."replaced_by_quote_id" IS NOT NULL) = ("quotes"."status" = 'REMPLACE'))
);
--> statement-breakpoint
-- Index d'unicité (entreprise, id) avant les clés étrangères composées qui s'y appuient.
CREATE UNIQUE INDEX "clients_org_id_uq" ON "clients" USING btree ("organization_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "quotes_org_id_uq" ON "quotes" USING btree ("organization_id","id");--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_user_same_org_fk" FOREIGN KEY ("organization_id","user_id") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "clients" ADD CONSTRAINT "clients_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "clients" ADD CONSTRAINT "clients_creator_same_org_fk" FOREIGN KEY ("organization_id","created_by") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_counters" ADD CONSTRAINT "quote_counters_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_documents" ADD CONSTRAINT "quote_documents_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_documents" ADD CONSTRAINT "quote_documents_quote_same_org_fk" FOREIGN KEY ("organization_id","quote_id") REFERENCES "public"."quotes"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_lines" ADD CONSTRAINT "quote_lines_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_lines" ADD CONSTRAINT "quote_lines_quote_same_org_fk" FOREIGN KEY ("organization_id","quote_id") REFERENCES "public"."quotes"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_lines" ADD CONSTRAINT "quote_lines_item_same_org_fk" FOREIGN KEY ("organization_id","catalog_item_id") REFERENCES "public"."catalog_items"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_settings" ADD CONSTRAINT "quote_settings_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_vat_totals" ADD CONSTRAINT "quote_vat_totals_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_vat_totals" ADD CONSTRAINT "quote_vat_totals_quote_same_org_fk" FOREIGN KEY ("organization_id","quote_id") REFERENCES "public"."quotes"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_signature_id_leader_signatures_id_fk" FOREIGN KEY ("signature_id") REFERENCES "public"."leader_signatures"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_client_same_org_fk" FOREIGN KEY ("organization_id","client_id") REFERENCES "public"."clients"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_creator_same_org_fk" FOREIGN KEY ("organization_id","created_by") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_signer_same_org_fk" FOREIGN KEY ("organization_id","signed_by") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_logs_org_entity_idx" ON "audit_logs" USING btree ("organization_id","entity_type","entity_id","at");--> statement-breakpoint
CREATE INDEX "clients_org_name_idx" ON "clients" USING btree ("organization_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "quote_documents_quote_uq" ON "quote_documents" USING btree ("quote_id");--> statement-breakpoint
CREATE UNIQUE INDEX "quote_lines_quote_position_uq" ON "quote_lines" USING btree ("quote_id","position");--> statement-breakpoint
CREATE INDEX "quote_lines_org_item_idx" ON "quote_lines" USING btree ("organization_id","catalog_item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "quotes_org_number_uq" ON "quotes" USING btree ("organization_id","number");--> statement-breakpoint
CREATE UNIQUE INDEX "quotes_org_year_seq_uq" ON "quotes" USING btree ("organization_id","year","seq");--> statement-breakpoint
CREATE INDEX "quotes_org_updated_idx" ON "quotes" USING btree ("organization_id","updated_at");--> statement-breakpoint
-- T2.2 (ADR-026) : partie écrite à la main. Droits minimaux, RLS forcée, devis signé figé, journal en ajout seulement.
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_replaced_by_same_org_fk" FOREIGN KEY ("organization_id","replaced_by_quote_id") REFERENCES "public"."quotes"("organization_id","id");--> statement-breakpoint
GRANT SELECT, INSERT ON clients TO timbak_app;--> statement-breakpoint
GRANT UPDATE (name, email, phone, address_line1, address_line2, postal_code, city, archived_at, updated_at) ON clients TO timbak_app;--> statement-breakpoint
GRANT SELECT, INSERT ON quote_settings TO timbak_app;--> statement-breakpoint
GRANT UPDATE (validity_days, payment_terms, deposit_bp, free_quote, insurer_name, insurance_policy, insurance_area, updated_at) ON quote_settings TO timbak_app;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON quotes TO timbak_app;--> statement-breakpoint
GRANT UPDATE (status, client_id, site, note, validity_days, deposit_bp, year, seq, number, signed_at, signed_by, signature_id, valid_until, charges_vat,
  total_ht_cents, total_vat_cents, total_ttc_cents, deposit_cents, company_snapshot, client_snapshot, accepted_at, refused_at, cancelled_at,
  replaced_by_quote_id, updated_at) ON quotes TO timbak_app;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON quote_lines TO timbak_app;--> statement-breakpoint
GRANT UPDATE (vat_bp, line_total_cents) ON quote_lines TO timbak_app;--> statement-breakpoint
GRANT SELECT, INSERT ON quote_vat_totals TO timbak_app;--> statement-breakpoint
GRANT SELECT, INSERT ON quote_counters TO timbak_app;--> statement-breakpoint
GRANT UPDATE (last_seq) ON quote_counters TO timbak_app;--> statement-breakpoint
GRANT SELECT, INSERT ON quote_documents TO timbak_app;--> statement-breakpoint
GRANT SELECT, INSERT ON audit_logs TO timbak_app;--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['clients', 'quote_settings', 'quotes', 'quote_lines', 'quote_vat_totals', 'quote_counters', 'quote_documents', 'audit_logs'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    -- Double condition : bonne entreprise ET (dirigeant OU tâche de fond). Le salarié ne lit ni n'écrit rien.
    EXECUTE format($p$CREATE POLICY org_admin_or_system ON %I FOR ALL TO timbak_app
      USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) IN ('ADMIN', 'SYSTEM'))
      WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) IN ('ADMIN', 'SYSTEM'))$p$, t);
  END LOOP;
END
$$;--> statement-breakpoint
-- Ajout seulement : PDF signés, journal d'audit, totaux figés. Même pour le propriétaire, même en réplication.
CREATE FUNCTION quotes_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Table en ajout seulement (%).', TG_TABLE_NAME;
END
$$;--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['quote_documents', 'audit_logs', 'quote_vat_totals'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION quotes_append_only()', t || '_no_change', t);
    EXECUTE format('ALTER TABLE %I ENABLE ALWAYS TRIGGER %I', t, t || '_no_change');
  END LOOP;
  FOREACH t IN ARRAY ARRAY['quote_documents', 'audit_logs', 'quote_vat_totals', 'quotes', 'quote_lines', 'quote_counters', 'clients'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION quotes_append_only()', t || '_no_truncate', t);
    EXECUTE format('ALTER TABLE %I ENABLE ALWAYS TRIGGER %I', t, t || '_no_truncate');
  END LOOP;
END
$$;--> statement-breakpoint
-- Compteurs : jamais supprimés, jamais en arrière.
CREATE FUNCTION quote_counters_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR NEW.last_seq < OLD.last_seq OR NEW.organization_id <> OLD.organization_id OR NEW.year <> OLD.year THEN
    RAISE EXCEPTION 'Compteur de devis : ni suppression, ni retour en arrière.';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER quote_counters_no_back BEFORE UPDATE OR DELETE ON quote_counters FOR EACH ROW EXECUTE FUNCTION quote_counters_guard();--> statement-breakpoint
ALTER TABLE quote_counters ENABLE ALWAYS TRIGGER quote_counters_no_back;--> statement-breakpoint
-- Devis figé dès la signature : seules les transitions permises (même table que `QUOTE_TRANSITIONS` de @timbak/shared)
-- et leurs dates changent ; un devis signé ne se supprime pas.
CREATE FUNCTION quotes_freeze() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  followups text[] := ARRAY['status', 'accepted_at', 'refused_at', 'cancelled_at', 'replaced_by_quote_id', 'updated_at'];
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'BROUILLON' THEN
      RAISE EXCEPTION 'Un devis signé ne se supprime pas.';
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.id <> OLD.id OR NEW.organization_id <> OLD.organization_id OR NEW.created_by <> OLD.created_by OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'Devis : identité non modifiable.';
  END IF;
  IF OLD.status = 'BROUILLON' THEN
    IF NEW.status NOT IN ('BROUILLON', 'SIGNE') THEN
      RAISE EXCEPTION 'Devis : passage % → % interdit.', OLD.status, NEW.status;
    END IF;
    -- Signature (niveau 3) : seulement le dirigeant connecté, en son nom ; jamais une tâche de fond (SYSTEM).
    IF NEW.status = 'SIGNE' AND (current_setting('app.role', true) IS DISTINCT FROM 'ADMIN'
        OR NEW.signed_by IS DISTINCT FROM nullif(current_setting('app.user_id', true), '')::uuid) THEN
      RAISE EXCEPTION 'Devis : seul le dirigeant connecté signe, en son nom.';
    END IF;
    RETURN NEW;
  END IF;
  IF NOT ((OLD.status = 'SIGNE' AND NEW.status IN ('ACCEPTE', 'REFUSE', 'REMPLACE')) OR (OLD.status = 'ACCEPTE' AND NEW.status = 'ANNULE')) THEN
    RAISE EXCEPTION 'Devis : passage % → % interdit.', OLD.status, NEW.status;
  END IF;
  IF (to_jsonb(NEW) - followups) IS DISTINCT FROM (to_jsonb(OLD) - followups)
     OR (OLD.accepted_at IS NOT NULL AND NEW.accepted_at IS DISTINCT FROM OLD.accepted_at) THEN
    RAISE EXCEPTION 'Un devis signé ne se modifie pas : le corriger crée un nouveau devis.';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER quotes_frozen BEFORE UPDATE OR DELETE ON quotes FOR EACH ROW EXECUTE FUNCTION quotes_freeze();--> statement-breakpoint
ALTER TABLE quotes ENABLE ALWAYS TRIGGER quotes_frozen;--> statement-breakpoint
-- Lignes et totaux : modifiables seulement tant que le devis est un brouillon (le devis est verrouillé en partage,
-- donc une modification ne peut pas se glisser pendant une signature).
CREATE FUNCTION quote_children_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_quote uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.quote_id ELSE NEW.quote_id END;
  v_status quote_status;
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.quote_id <> OLD.quote_id OR NEW.organization_id <> OLD.organization_id) THEN
    RAISE EXCEPTION 'Ligne de devis : rattachement non modifiable.';
  END IF;
  SELECT status INTO v_status FROM public.quotes WHERE id = v_quote FOR SHARE;
  IF v_status IS NOT NULL AND v_status <> 'BROUILLON' THEN
    RAISE EXCEPTION 'Les lignes d''un devis signé ne se modifient pas.';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;--> statement-breakpoint
CREATE TRIGGER quote_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON quote_lines FOR EACH ROW EXECUTE FUNCTION quote_children_guard();--> statement-breakpoint
ALTER TABLE quote_lines ENABLE ALWAYS TRIGGER quote_lines_guard;--> statement-breakpoint
CREATE TRIGGER quote_vat_totals_guard BEFORE INSERT ON quote_vat_totals FOR EACH ROW EXECUTE FUNCTION quote_children_guard();--> statement-breakpoint
ALTER TABLE quote_vat_totals ENABLE ALWAYS TRIGGER quote_vat_totals_guard;--> statement-breakpoint
CREATE TRIGGER quote_documents_guard BEFORE INSERT ON quote_documents FOR EACH ROW EXECUTE FUNCTION quote_children_guard();--> statement-breakpoint
ALTER TABLE quote_documents ENABLE ALWAYS TRIGGER quote_documents_guard;
