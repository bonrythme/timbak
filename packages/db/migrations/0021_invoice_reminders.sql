ALTER TYPE "public"."pending_action_kind" ADD VALUE 'INVOICE_REMINDER';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'INVOICE_REMINDED';--> statement-breakpoint
CREATE TABLE "invoice_reminder_stops" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"stopped" boolean NOT NULL,
	"by" uuid NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "invoice_reminders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"step" smallint NOT NULL,
	"action_id" uuid NOT NULL,
	"prepared_on" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invoice_reminders_step" CHECK ("invoice_reminders"."step" BETWEEN 1 AND 3)
);
--> statement-breakpoint
ALTER TABLE "invoice_reminder_stops" ADD CONSTRAINT "invoice_reminder_stops_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_reminder_stops" ADD CONSTRAINT "invoice_reminder_stops_invoice_same_org_fk" FOREIGN KEY ("organization_id","invoice_id") REFERENCES "public"."invoices"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_reminder_stops" ADD CONSTRAINT "invoice_reminder_stops_user_same_org_fk" FOREIGN KEY ("organization_id","by") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_reminders" ADD CONSTRAINT "invoice_reminders_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_reminders" ADD CONSTRAINT "invoice_reminders_invoice_same_org_fk" FOREIGN KEY ("organization_id","invoice_id") REFERENCES "public"."invoices"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_reminders" ADD CONSTRAINT "invoice_reminders_action_same_org_fk" FOREIGN KEY ("organization_id","action_id") REFERENCES "public"."pending_actions"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "invoice_reminder_stops_invoice_idx" ON "invoice_reminder_stops" USING btree ("organization_id","invoice_id","at");--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_reminders_action_uq" ON "invoice_reminders" USING btree ("action_id");--> statement-breakpoint
CREATE INDEX "invoice_reminders_invoice_idx" ON "invoice_reminders" USING btree ("organization_id","invoice_id");--> statement-breakpoint
-- T2.5 relances d'impayés (ADR-035). Mêmes règles que partout : bonne entreprise ET (dirigeant OU tâche de fond).
GRANT SELECT, INSERT ON invoice_reminders, invoice_reminder_stops TO timbak_app;--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['invoice_reminders', 'invoice_reminder_stops'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY org_admin_or_system ON %I FOR ALL TO timbak_app
      USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) IN ('ADMIN', 'SYSTEM'))
      WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) IN ('ADMIN', 'SYSTEM'))$p$, t);
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION quotes_append_only()', t || '_no_change', t);
    EXECUTE format('ALTER TABLE %I ENABLE ALWAYS TRIGGER %I', t, t || '_no_change');
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION quotes_append_only()', t || '_no_truncate', t);
    EXECUTE format('ALTER TABLE %I ENABLE ALWAYS TRIGGER %I', t, t || '_no_truncate');
  END LOOP;
END
$$;--> statement-breakpoint
-- Liste des entreprises à parcourir par le passage horaire (accord de Nicolas du 14/12, même modèle que
-- `actions_private` et `einvoice_private`) : rend seulement des identifiants d'entreprise ayant au moins une
-- facture émise (hors avoir) dont l'échéance est passée de 2 à 62 jours (marge d'un jour pour les fuseaux) ;
-- le passage trie ensuite, entreprise par entreprise, sous RLS. Réservée à la tâche de fond (`SYSTEM`).
GRANT SELECT ON public.invoices TO timbak_jobs;--> statement-breakpoint
CREATE POLICY jobs_definer ON public.invoices FOR SELECT TO timbak_jobs USING (true);--> statement-breakpoint
CREATE SCHEMA reminders_private;--> statement-breakpoint
REVOKE ALL ON SCHEMA reminders_private FROM PUBLIC;--> statement-breakpoint
GRANT USAGE ON SCHEMA reminders_private TO timbak_app;--> statement-breakpoint
CREATE FUNCTION reminders_private.orgs_with_open_invoices()
RETURNS SETOF uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF coalesce(current_setting('app.role', true), '') <> 'SYSTEM' THEN
    RAISE EXCEPTION 'Réservé à la tâche de fond des relances.';
  END IF;
  RETURN QUERY
    SELECT DISTINCT i.organization_id FROM public.invoices i
    WHERE i.status = 'EMISE' AND i.kind <> 'AVOIR'
      AND i.due_on <= current_date - 2 AND i.due_on >= current_date - 62
    ORDER BY i.organization_id;
END
$$;--> statement-breakpoint
ALTER FUNCTION reminders_private.orgs_with_open_invoices() OWNER TO timbak_jobs;--> statement-breakpoint
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA reminders_private FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA reminders_private TO timbak_app;
