CREATE TABLE "quote_local_drafts" (
	"organization_id" uuid NOT NULL,
	"local_draft_id" uuid NOT NULL,
	"quote_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"discarded_at" timestamp with time zone,
	CONSTRAINT "quote_local_drafts_organization_id_local_draft_id_pk" PRIMARY KEY("organization_id","local_draft_id")
);
--> statement-breakpoint
ALTER TABLE "quotes" ADD COLUMN "edited_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "quote_local_drafts" ADD CONSTRAINT "quote_local_drafts_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "quote_local_drafts_quote_uq" ON "quote_local_drafts" USING btree ("quote_id");--> statement-breakpoint
-- T3.2 (ADR-039). Un devis supprimé (brouillon abandonné) laisse sa correspondance, sans devis : un rejeu venu
-- d'un appareil répond « abandonné » au lieu de recréer le brouillon.
ALTER TABLE "quote_local_drafts" ADD CONSTRAINT "quote_local_drafts_quote_same_org_fk" FOREIGN KEY ("organization_id","quote_id") REFERENCES "public"."quotes"("organization_id","id") ON DELETE SET NULL ("quote_id") ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_local_drafts" ADD CONSTRAINT "quote_local_drafts_discarded" CHECK ("discarded_at" IS NULL OR "quote_id" IS NULL);--> statement-breakpoint
-- Brouillons existants : la dernière modification connue est leur dernier enregistrement (les devis signés sont figés).
UPDATE "quotes" SET "edited_at" = "updated_at" WHERE "status" = 'BROUILLON';--> statement-breakpoint
GRANT UPDATE (edited_at) ON quotes TO timbak_app;--> statement-breakpoint
GRANT SELECT, INSERT ON quote_local_drafts TO timbak_app;--> statement-breakpoint
GRANT UPDATE (quote_id, discarded_at) ON quote_local_drafts TO timbak_app;--> statement-breakpoint
ALTER TABLE quote_local_drafts ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE quote_local_drafts FORCE ROW LEVEL SECURITY;--> statement-breakpoint
-- Dirigeant et tâches de fond seulement ; le salarié ne voit rien (ADR-038).
CREATE POLICY org_admin_or_system ON quote_local_drafts FOR ALL TO timbak_app
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) IN ('ADMIN', 'SYSTEM'))
  WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) IN ('ADMIN', 'SYSTEM'));
