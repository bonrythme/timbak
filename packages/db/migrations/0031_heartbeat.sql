CREATE TABLE "heartbeat_days" (
	"organization_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"local_date" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "heartbeat_days_pk" PRIMARY KEY("organization_id","kind","local_date"),
	CONSTRAINT "heartbeat_days_kind" CHECK ("heartbeat_days"."kind" IN ('BRIEFING', 'RADAR'))
);
--> statement-breakpoint
CREATE TABLE "home_hidden_subjects" (
	"organization_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"family" text NOT NULL,
	"subject" text NOT NULL,
	"until_date" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "home_hidden_subjects_pk" PRIMARY KEY("organization_id","user_id","family","subject"),
	CONSTRAINT "home_hidden_subjects_family" CHECK (char_length("home_hidden_subjects"."family") BETWEEN 1 AND 40),
	CONSTRAINT "home_hidden_subjects_subject" CHECK (char_length("home_hidden_subjects"."subject") BETWEEN 1 AND 100)
);
--> statement-breakpoint
ALTER TABLE "heartbeat_days" ADD CONSTRAINT "heartbeat_days_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "home_hidden_subjects" ADD CONSTRAINT "home_hidden_subjects_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "home_hidden_subjects" ADD CONSTRAINT "home_hidden_subjects_user_same_org_fk" FOREIGN KEY ("organization_id","user_id") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- T4.2 (ADR-046). Droits de l'API : le jour enregistré ne se modifie ni ne s'efface ; un masquage se prolonge (date
-- seulement) ou s'efface une fois passé.
GRANT SELECT, INSERT ON heartbeat_days TO timbak_app;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON home_hidden_subjects TO timbak_app;--> statement-breakpoint
GRANT UPDATE (until_date) ON home_hidden_subjects TO timbak_app;--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['heartbeat_days', 'home_hidden_subjects'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION quotes_append_only()', t || '_no_truncate', t);
    EXECUTE format('ALTER TABLE %I ENABLE ALWAYS TRIGGER %I', t, t || '_no_truncate');
  END LOOP;
END
$$;--> statement-breakpoint
-- Jour du briefing / du radar : dirigeant et tâches de fond de l'entreprise ; le salarié n'a aucune ligne.
CREATE POLICY org_admin_or_system ON heartbeat_days FOR ALL TO timbak_app
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) IN ('ADMIN', 'SYSTEM'))
  WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) IN ('ADMIN', 'SYSTEM'));--> statement-breakpoint
-- Sujets masqués : chaque dirigeant ne voit et ne touche que les siens ; les tâches de fond voient ceux de l'entreprise.
CREATE POLICY org_admin_or_system ON home_hidden_subjects FOR ALL TO timbak_app
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND (
    current_setting('app.role', true) = 'SYSTEM'
    OR (current_setting('app.role', true) = 'ADMIN' AND user_id = nullif(current_setting('app.user_id', true), '')::uuid)))
  WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND (
    current_setting('app.role', true) = 'SYSTEM'
    OR (current_setting('app.role', true) = 'ADMIN' AND user_id = nullif(current_setting('app.user_id', true), '')::uuid)));--> statement-breakpoint
-- Rattrapage des lectures de demandes (accord de Nicolas du 16/12, modèle ADR-040) : seulement les entreprises qui ont
-- une lecture due. timbak_jobs lit, en plus de l'entreprise, l'état de lecture et la prochaine tentative — jamais les
-- coordonnées ni le texte du client.
GRANT SELECT (reading_state, next_retry_at) ON public.client_requests TO timbak_jobs;--> statement-breakpoint
CREATE FUNCTION request_private.orgs_with_request_reading(p_now timestamptz)
RETURNS SETOF uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF coalesce(current_setting('app.role', true), '') <> 'SYSTEM' THEN
    RAISE EXCEPTION 'Réservé aux tâches de fond des demandes.';
  END IF;
  RETURN QUERY
    SELECT DISTINCT r.organization_id FROM public.client_requests r
    WHERE (r.reading_state = 'A_LIRE' AND (r.next_retry_at IS NULL OR r.next_retry_at <= p_now))
       OR r.reading_state = 'EN_COURS'
    ORDER BY r.organization_id;
END
$$;--> statement-breakpoint
ALTER FUNCTION request_private.orgs_with_request_reading(timestamptz) OWNER TO timbak_jobs;--> statement-breakpoint
REVOKE ALL ON FUNCTION request_private.orgs_with_request_reading(timestamptz) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION request_private.orgs_with_request_reading(timestamptz) TO timbak_app;
