CREATE TYPE "public"."signature_source" AS ENUM('DRAWN', 'PHOTO');--> statement-breakpoint
CREATE TABLE "leader_signatures" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"image_png" "bytea" NOT NULL,
	"source" "signature_source" NOT NULL,
	"sha256" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"replaced_at" timestamp with time zone,
	CONSTRAINT "leader_signatures_size" CHECK (octet_length("leader_signatures"."image_png") BETWEEN 8 AND 204800),
	CONSTRAINT "leader_signatures_sha256" CHECK ("leader_signatures"."sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "signature_deferred_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "leader_signatures" ADD CONSTRAINT "leader_signatures_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leader_signatures" ADD CONSTRAINT "leader_signatures_user_same_org_fk" FOREIGN KEY ("organization_id","user_id") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "leader_signatures_one_active" ON "leader_signatures" USING btree ("organization_id") WHERE "leader_signatures"."replaced_at" IS NULL;--> statement-breakpoint
CREATE INDEX "leader_signatures_org_created_idx" ON "leader_signatures" USING btree ("organization_id","created_at");--> statement-breakpoint
-- T1.1 étape 2 : signature du dirigeant (CLAUDE.md §3 règles 1 et 2, ADR-016, ADR-021).
-- L'API lit et ajoute ; elle ne peut modifier que `replaced_at` ; jamais supprimer.
GRANT SELECT, INSERT ON leader_signatures TO timbak_app;--> statement-breakpoint
GRANT UPDATE (replaced_at) ON leader_signatures TO timbak_app;--> statement-breakpoint
ALTER TABLE leader_signatures ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE leader_signatures FORCE ROW LEVEL SECURITY;--> statement-breakpoint
-- Double condition : bonne entreprise ET rôle dirigeant. Même une route salarié boguée ne lirait rien.
CREATE POLICY org_admin_only ON leader_signatures FOR ALL TO timbak_app
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) = 'ADMIN')
  WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) = 'ADMIN');--> statement-breakpoint
-- Même pour le propriétaire : aucune suppression ; seule `replaced_at` passe de vide à une date.
CREATE FUNCTION leader_signatures_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND OLD.replaced_at IS NULL AND NEW.replaced_at IS NOT NULL
     AND NEW.id = OLD.id AND NEW.organization_id = OLD.organization_id AND NEW.user_id = OLD.user_id
     AND NEW.image_png = OLD.image_png AND NEW.source = OLD.source AND NEW.sha256 = OLD.sha256
     AND NEW.created_at = OLD.created_at THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Une signature ne se modifie pas et ne se supprime pas : en enregistrer une nouvelle.';
END
$$;--> statement-breakpoint
CREATE TRIGGER leader_signatures_no_change BEFORE UPDATE OR DELETE ON leader_signatures
  FOR EACH ROW EXECUTE FUNCTION leader_signatures_guard();--> statement-breakpoint
CREATE TRIGGER leader_signatures_no_truncate BEFORE TRUNCATE ON leader_signatures
  FOR EACH STATEMENT EXECUTE FUNCTION leader_signatures_guard();--> statement-breakpoint
ALTER TABLE leader_signatures ENABLE ALWAYS TRIGGER leader_signatures_no_change;--> statement-breakpoint
ALTER TABLE leader_signatures ENABLE ALWAYS TRIGGER leader_signatures_no_truncate;
