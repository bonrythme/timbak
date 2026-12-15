ALTER TYPE "public"."pending_action_kind" ADD VALUE 'DEPOT_EMAIL';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'FOLDER_OPENED';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'DEPOT_LINK_EMAILED';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'PIECE_ACCEPTED';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'PIECE_REDO';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'FOLDER_FILE_ERASED';--> statement-breakpoint
CREATE TABLE "folder_file_contents" (
	"file_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"content" "bytea",
	"purged_at" timestamp with time zone,
	CONSTRAINT "folder_file_contents_pk" PRIMARY KEY("file_id"),
	CONSTRAINT "folder_file_contents_size" CHECK ("folder_file_contents"."content" IS NULL OR octet_length("folder_file_contents"."content") BETWEEN 1 AND 20971520),
	CONSTRAINT "folder_file_contents_purged" CHECK (("folder_file_contents"."content" IS NULL) = ("folder_file_contents"."purged_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "folder_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"piece_id" uuid NOT NULL,
	"seq" smallint NOT NULL,
	"source" text NOT NULL,
	"mime" text NOT NULL,
	"byte_size" integer NOT NULL,
	"sha256" text NOT NULL,
	"link_id" uuid,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"superseded_at" timestamp with time zone,
	"purged_at" timestamp with time zone,
	"ai_status" text DEFAULT 'A_FAIRE' NOT NULL,
	"ai_verdict" text,
	"ai_motif" text,
	"ai_attempts" smallint DEFAULT 0 NOT NULL,
	"ai_claimed_at" timestamp with time zone,
	"next_retry_at" timestamp with time zone,
	"ai_reruns" smallint DEFAULT 0 NOT NULL,
	CONSTRAINT "folder_files_seq" CHECK ("folder_files"."seq" >= 1),
	CONSTRAINT "folder_files_source" CHECK ("folder_files"."source" IN ('CLIENT', 'TERRAIN', 'SIGNATURE', 'DIRIGEANT')),
	CONSTRAINT "folder_files_mime" CHECK ("folder_files"."mime" IN ('image/jpeg', 'image/png', 'application/pdf')),
	CONSTRAINT "folder_files_size" CHECK ("folder_files"."byte_size" >= 1 AND "folder_files"."byte_size" <= CASE WHEN "folder_files"."source" = 'SIGNATURE' THEN 20971520 ELSE 10485760 END),
	CONSTRAINT "folder_files_sha256" CHECK ("folder_files"."sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "folder_files_ai_status" CHECK ("folder_files"."ai_status" IN ('A_FAIRE', 'EN_COURS', 'FAITE', 'ECHEC', 'SAUTEE')),
	CONSTRAINT "folder_files_ai_verdict" CHECK ("folder_files"."ai_verdict" IS NULL OR "folder_files"."ai_verdict" IN ('OK', 'A_VERIFIER', 'ILLISIBLE')),
	CONSTRAINT "folder_files_ai_motif" CHECK ("folder_files"."ai_motif" IS NULL OR char_length("folder_files"."ai_motif") <= 120),
	CONSTRAINT "folder_files_ai_counts" CHECK ("folder_files"."ai_attempts" BETWEEN 0 AND 3 AND "folder_files"."ai_reruns" BETWEEN 0 AND 1)
);
--> statement-breakpoint
CREATE TABLE "folder_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"folder_id" uuid NOT NULL,
	"token_sha256" text NOT NULL,
	"key_version" smallint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_by" uuid NOT NULL,
	CONSTRAINT "folder_links_token" CHECK ("folder_links"."token_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "folder_links_key_version" CHECK ("folder_links"."key_version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "folder_pieces" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"folder_id" uuid NOT NULL,
	"position" smallint NOT NULL,
	"label" text NOT NULL,
	"instructions" text DEFAULT '' NOT NULL,
	"accept" text NOT NULL,
	"checks" text[] DEFAULT '{}'::text[] NOT NULL,
	"status" text DEFAULT 'A_DEPOSER' NOT NULL,
	"redo_reason" text,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"accepted_through_seq" smallint,
	CONSTRAINT "folder_pieces_label" CHECK (char_length("folder_pieces"."label") BETWEEN 1 AND 80 AND "folder_pieces"."label" !~ '[[:cntrl:]]'),
	CONSTRAINT "folder_pieces_instructions" CHECK (char_length("folder_pieces"."instructions") <= 300),
	CONSTRAINT "folder_pieces_accept" CHECK ("folder_pieces"."accept" IN ('PHOTO', 'PDF', 'LES_DEUX')),
	CONSTRAINT "folder_pieces_checks" CHECK ("folder_pieces"."checks" <@ ARRAY['LISIBLE', 'DATE_VISIBLE', 'ADRESSE_VISIBLE']::text[]),
	CONSTRAINT "folder_pieces_status" CHECK ("folder_pieces"."status" IN ('A_DEPOSER', 'RECUE', 'ACCEPTEE', 'A_REFAIRE', 'RETIREE')),
	CONSTRAINT "folder_pieces_reason" CHECK ("folder_pieces"."redo_reason" IS NULL OR (char_length("folder_pieces"."redo_reason") BETWEEN 1 AND 200 AND "folder_pieces"."redo_reason" !~ '[[:cntrl:]]')),
	CONSTRAINT "folder_pieces_accepted" CHECK (("folder_pieces"."status" = 'ACCEPTEE') = ("folder_pieces"."accepted_through_seq" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "folders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"quote_id" uuid,
	"mission_id" uuid,
	"title" text NOT NULL,
	"archived_at" timestamp with time zone,
	"opened_by" uuid NOT NULL,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"first_link_shared_at" timestamp with time zone,
	"checks_used" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "folders_title" CHECK (char_length("folders"."title") BETWEEN 1 AND 120 AND "folders"."title" !~ '[[:cntrl:]]'),
	CONSTRAINT "folders_checks_used" CHECK ("folders"."checks_used" >= 0)
);
--> statement-breakpoint
CREATE TABLE "piece_list_catalog" (
	"organization_id" uuid NOT NULL,
	"list_id" uuid NOT NULL,
	"catalog_item_id" uuid NOT NULL,
	CONSTRAINT "piece_list_catalog_pk" PRIMARY KEY("list_id","catalog_item_id")
);
--> statement-breakpoint
CREATE TABLE "piece_list_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"list_id" uuid NOT NULL,
	"position" smallint NOT NULL,
	"label" text NOT NULL,
	"instructions" text DEFAULT '' NOT NULL,
	"accept" text NOT NULL,
	"checks" text[] DEFAULT '{}'::text[] NOT NULL,
	CONSTRAINT "piece_list_items_label" CHECK (char_length("piece_list_items"."label") BETWEEN 1 AND 80 AND "piece_list_items"."label" !~ '[[:cntrl:]]'),
	CONSTRAINT "piece_list_items_instructions" CHECK (char_length("piece_list_items"."instructions") <= 300),
	CONSTRAINT "piece_list_items_accept" CHECK ("piece_list_items"."accept" IN ('PHOTO', 'PDF', 'LES_DEUX')),
	CONSTRAINT "piece_list_items_checks" CHECK ("piece_list_items"."checks" <@ ARRAY['LISIBLE', 'DATE_VISIBLE', 'ADRESSE_VISIBLE']::text[]),
	CONSTRAINT "piece_list_items_position" CHECK ("piece_list_items"."position" BETWEEN 1 AND 30)
);
--> statement-breakpoint
CREATE TABLE "piece_lists" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"archived_at" timestamp with time zone,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "piece_lists_name" CHECK (char_length("piece_lists"."name") BETWEEN 1 AND 80 AND "piece_lists"."name" !~ '[[:cntrl:]]')
);
--> statement-breakpoint
ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_entity";--> statement-breakpoint
ALTER TABLE "external_documents" ADD COLUMN "folder_file_id" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "folder_files_org_id_uq" ON "folder_files" USING btree ("organization_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "folder_files_piece_seq_uq" ON "folder_files" USING btree ("piece_id","seq");--> statement-breakpoint
CREATE INDEX "folder_files_link_idx" ON "folder_files" USING btree ("link_id","received_at");--> statement-breakpoint
CREATE INDEX "folder_files_ai_idx" ON "folder_files" USING btree ("organization_id","ai_status","received_at");--> statement-breakpoint
CREATE UNIQUE INDEX "folder_links_org_id_uq" ON "folder_links" USING btree ("organization_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "folder_links_token_uq" ON "folder_links" USING btree ("token_sha256");--> statement-breakpoint
CREATE UNIQUE INDEX "folder_links_one_active_uq" ON "folder_links" USING btree ("folder_id") WHERE "folder_links"."revoked_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "folder_pieces_org_id_uq" ON "folder_pieces" USING btree ("organization_id","id");--> statement-breakpoint
CREATE INDEX "folder_pieces_folder_idx" ON "folder_pieces" USING btree ("folder_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "folders_org_id_uq" ON "folders" USING btree ("organization_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "folders_org_quote_uq" ON "folders" USING btree ("organization_id","quote_id");--> statement-breakpoint
CREATE INDEX "folders_org_opened_idx" ON "folders" USING btree ("organization_id","opened_at");--> statement-breakpoint
CREATE INDEX "piece_list_catalog_item_idx" ON "piece_list_catalog" USING btree ("organization_id","catalog_item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "piece_list_items_list_pos_uq" ON "piece_list_items" USING btree ("list_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "piece_lists_org_id_uq" ON "piece_lists" USING btree ("organization_id","id");--> statement-breakpoint
ALTER TABLE "folder_file_contents" ADD CONSTRAINT "folder_file_contents_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "folder_file_contents" ADD CONSTRAINT "folder_file_contents_file_same_org_fk" FOREIGN KEY ("organization_id","file_id") REFERENCES "public"."folder_files"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "folder_files" ADD CONSTRAINT "folder_files_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "folder_files" ADD CONSTRAINT "folder_files_piece_same_org_fk" FOREIGN KEY ("organization_id","piece_id") REFERENCES "public"."folder_pieces"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "folder_files" ADD CONSTRAINT "folder_files_link_same_org_fk" FOREIGN KEY ("organization_id","link_id") REFERENCES "public"."folder_links"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "folder_links" ADD CONSTRAINT "folder_links_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "folder_links" ADD CONSTRAINT "folder_links_folder_same_org_fk" FOREIGN KEY ("organization_id","folder_id") REFERENCES "public"."folders"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "folder_links" ADD CONSTRAINT "folder_links_creator_same_org_fk" FOREIGN KEY ("organization_id","created_by") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "folder_pieces" ADD CONSTRAINT "folder_pieces_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "folder_pieces" ADD CONSTRAINT "folder_pieces_folder_same_org_fk" FOREIGN KEY ("organization_id","folder_id") REFERENCES "public"."folders"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "folder_pieces" ADD CONSTRAINT "folder_pieces_decider_same_org_fk" FOREIGN KEY ("organization_id","decided_by") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "folders" ADD CONSTRAINT "folders_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "folders" ADD CONSTRAINT "folders_client_same_org_fk" FOREIGN KEY ("organization_id","client_id") REFERENCES "public"."clients"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "folders" ADD CONSTRAINT "folders_quote_same_org_fk" FOREIGN KEY ("organization_id","quote_id") REFERENCES "public"."quotes"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "folders" ADD CONSTRAINT "folders_mission_same_org_fk" FOREIGN KEY ("organization_id","mission_id") REFERENCES "public"."missions"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "folders" ADD CONSTRAINT "folders_opener_same_org_fk" FOREIGN KEY ("organization_id","opened_by") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "piece_list_catalog" ADD CONSTRAINT "piece_list_catalog_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "piece_list_catalog" ADD CONSTRAINT "piece_list_catalog_list_same_org_fk" FOREIGN KEY ("organization_id","list_id") REFERENCES "public"."piece_lists"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "piece_list_catalog" ADD CONSTRAINT "piece_list_catalog_item_same_org_fk" FOREIGN KEY ("organization_id","catalog_item_id") REFERENCES "public"."catalog_items"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "piece_list_items" ADD CONSTRAINT "piece_list_items_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "piece_list_items" ADD CONSTRAINT "piece_list_items_list_same_org_fk" FOREIGN KEY ("organization_id","list_id") REFERENCES "public"."piece_lists"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "piece_lists" ADD CONSTRAINT "piece_lists_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "piece_lists" ADD CONSTRAINT "piece_lists_creator_same_org_fk" FOREIGN KEY ("organization_id","created_by") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "external_documents" ADD CONSTRAINT "external_documents_folder_file_same_org_fk" FOREIGN KEY ("organization_id","folder_file_id") REFERENCES "public"."folder_files"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_entity" CHECK ("audit_logs"."entity_type" IN ('QUOTE', 'INVOICE', 'INVOICE_PAYMENT', 'BANK_IMPORT', 'BANK_MATCH', 'EINVOICE_CONNECTION', 'RECEIVED_INVOICE', 'EINVOICE_REPORT', 'EXTERNAL_DOCUMENT', 'FOLDER', 'FOLDER_PIECE', 'FOLDER_FILE'));--> statement-breakpoint
-- T3.3 étape 2 (ADR-042) : droits de l'API. Rien n'est jamais supprimé, sauf le contenu d'un modèle de pièces
-- (remplacé en entier à chaque enregistrement). Fichiers : ajout, avis, mise de côté et effacement seulement.
GRANT SELECT, INSERT ON piece_lists TO timbak_app;--> statement-breakpoint
GRANT UPDATE (name, archived_at, updated_at) ON piece_lists TO timbak_app;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON piece_list_items TO timbak_app;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON piece_list_catalog TO timbak_app;--> statement-breakpoint
GRANT SELECT, INSERT ON folders TO timbak_app;--> statement-breakpoint
GRANT UPDATE (title, mission_id, archived_at, first_link_shared_at, checks_used) ON folders TO timbak_app;--> statement-breakpoint
GRANT SELECT, INSERT ON folder_pieces TO timbak_app;--> statement-breakpoint
GRANT UPDATE (position, label, instructions, status, redo_reason, decided_by, decided_at, accepted_through_seq) ON folder_pieces TO timbak_app;--> statement-breakpoint
GRANT SELECT, INSERT ON folder_files TO timbak_app;--> statement-breakpoint
GRANT UPDATE (superseded_at, purged_at, ai_status, ai_verdict, ai_motif, ai_attempts, ai_claimed_at, next_retry_at, ai_reruns) ON folder_files TO timbak_app;--> statement-breakpoint
GRANT SELECT, INSERT ON folder_file_contents TO timbak_app;--> statement-breakpoint
GRANT UPDATE (content, purged_at) ON folder_file_contents TO timbak_app;--> statement-breakpoint
GRANT SELECT, INSERT ON folder_links TO timbak_app;--> statement-breakpoint
GRANT UPDATE (revoked_at) ON folder_links TO timbak_app;--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['piece_lists', 'piece_list_items', 'piece_list_catalog', 'folders', 'folder_pieces', 'folder_files', 'folder_file_contents', 'folder_links'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION quotes_append_only()', t || '_no_truncate', t);
    EXECUTE format('ALTER TABLE %I ENABLE ALWAYS TRIGGER %I', t, t || '_no_truncate');
    -- Dirigeant et tâches de fond de l'entreprise seulement : le salarié n'a aucune ligne (CLAUDE.md § 3 règle 2).
    EXECUTE format($p$CREATE POLICY org_admin_or_system ON %I FOR ALL TO timbak_app
      USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) IN ('ADMIN', 'SYSTEM'))
      WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) IN ('ADMIN', 'SYSTEM'))$p$, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['piece_lists', 'folders', 'folder_pieces', 'folder_links'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE DELETE ON %I FOR EACH ROW EXECUTE FUNCTION quotes_append_only()', t || '_no_delete', t);
    EXECUTE format('ALTER TABLE %I ENABLE ALWAYS TRIGGER %I', t, t || '_no_delete');
  END LOOP;
END
$$;--> statement-breakpoint
-- Fichiers : jamais supprimés ; seuls changent l'avis de l'assistant, la mise de côté (une fois, jamais annulée)
-- et l'effacement (une fois, sous SYSTEM). Même pour le propriétaire de la base (ENABLE ALWAYS).
CREATE FUNCTION folder_files_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'folder_files : jamais supprimé';
  END IF;
  IF (NEW.id, NEW.organization_id, NEW.piece_id, NEW.seq, NEW.source, NEW.mime, NEW.byte_size, NEW.sha256, NEW.link_id, NEW.received_at)
     IS DISTINCT FROM (OLD.id, OLD.organization_id, OLD.piece_id, OLD.seq, OLD.source, OLD.mime, OLD.byte_size, OLD.sha256, OLD.link_id, OLD.received_at) THEN
    RAISE EXCEPTION 'folder_files : un fichier reçu ne change pas';
  END IF;
  IF NEW.superseded_at IS DISTINCT FROM OLD.superseded_at
     AND (OLD.superseded_at IS NOT NULL OR NEW.superseded_at IS NULL OR NEW.superseded_at > now() + interval '5 minutes') THEN
    RAISE EXCEPTION 'folder_files : mise de côté une seule fois, jamais annulée';
  END IF;
  IF NEW.purged_at IS DISTINCT FROM OLD.purged_at
     AND (OLD.purged_at IS NOT NULL OR NEW.purged_at IS NULL OR current_setting('app.role', true) IS DISTINCT FROM 'SYSTEM') THEN
    RAISE EXCEPTION 'folder_files : seul l''effacement (SYSTEM) pose purged_at, une fois';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER folder_files_guard BEFORE UPDATE OR DELETE ON folder_files FOR EACH ROW EXECUTE FUNCTION folder_files_guard();--> statement-breakpoint
ALTER TABLE folder_files ENABLE ALWAYS TRIGGER folder_files_guard;--> statement-breakpoint
CREATE FUNCTION folder_file_contents_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'folder_file_contents : jamais supprimé (effacement des octets sous SYSTEM seulement)';
  END IF;
  IF NEW.file_id IS DISTINCT FROM OLD.file_id OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
     OR OLD.content IS NULL OR NEW.content IS NOT NULL OR NEW.purged_at IS NULL
     OR current_setting('app.role', true) IS DISTINCT FROM 'SYSTEM' THEN
    RAISE EXCEPTION 'folder_file_contents : seul l''effacement (SYSTEM) change les octets';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER folder_file_contents_guard BEFORE UPDATE OR DELETE ON folder_file_contents FOR EACH ROW EXECUTE FUNCTION folder_file_contents_guard();--> statement-breakpoint
ALTER TABLE folder_file_contents ENABLE ALWAYS TRIGGER folder_file_contents_guard;--> statement-breakpoint
-- Page publique de dépôt (ADR-042) : une seule fonction, en lecture seule, propriété d'un rôle sans connexion ni
-- exemption de RLS, qui n'a le droit de lire que les colonnes affichées au client (rien sur clients, devis, montants).
-- Le dépôt lui-même est écrit par l'API sous SYSTEM, après cette vérification du lien.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'timbak_depot') THEN
    CREATE ROLE timbak_depot NOLOGIN;
  END IF;
END
$$;--> statement-breakpoint
ALTER ROLE timbak_depot NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO timbak_depot;--> statement-breakpoint
GRANT SELECT (id, name, legal_name) ON public.organizations TO timbak_depot;--> statement-breakpoint
GRANT SELECT (id, organization_id, title, archived_at) ON public.folders TO timbak_depot;--> statement-breakpoint
GRANT SELECT (id, folder_id, position, label, instructions, accept, status, redo_reason) ON public.folder_pieces TO timbak_depot;--> statement-breakpoint
GRANT SELECT (piece_id, superseded_at, purged_at) ON public.folder_files TO timbak_depot;--> statement-breakpoint
GRANT SELECT (id, organization_id, folder_id, token_sha256, expires_at, revoked_at) ON public.folder_links TO timbak_depot;--> statement-breakpoint
CREATE POLICY depot_read ON public.organizations FOR SELECT TO timbak_depot USING (true);--> statement-breakpoint
CREATE POLICY depot_read ON public.folders FOR SELECT TO timbak_depot USING (true);--> statement-breakpoint
CREATE POLICY depot_read ON public.folder_pieces FOR SELECT TO timbak_depot USING (true);--> statement-breakpoint
CREATE POLICY depot_read ON public.folder_files FOR SELECT TO timbak_depot USING (true);--> statement-breakpoint
CREATE POLICY depot_read ON public.folder_links FOR SELECT TO timbak_depot USING (true);--> statement-breakpoint
CREATE SCHEMA depot_private;--> statement-breakpoint
REVOKE ALL ON SCHEMA depot_private FROM PUBLIC;--> statement-breakpoint
GRANT USAGE ON SCHEMA depot_private TO timbak_app;--> statement-breakpoint
CREATE FUNCTION depot_private.depot_resolve(p_token_sha256 text)
RETURNS TABLE(organization_id uuid, folder_id uuid, link_id uuid, company_name text, folder_title text, pieces jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT l.organization_id, f.id, l.id, coalesce(nullif(o.legal_name, ''), o.name), f.title,
    coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', p.id, 'label', p.label, 'instructions', p.instructions, 'accept', p.accept, 'state', p.status, 'reason', p.redo_reason,
        'files', (SELECT count(*) FROM public.folder_files ff WHERE ff.piece_id = p.id AND ff.superseded_at IS NULL AND ff.purged_at IS NULL)
      ) ORDER BY p.position)
      FROM public.folder_pieces p WHERE p.folder_id = f.id AND p.status <> 'RETIREE'
    ), '[]'::jsonb)
  FROM public.folder_links l
  JOIN public.folders f ON f.id = l.folder_id AND f.organization_id = l.organization_id
  JOIN public.organizations o ON o.id = l.organization_id
  WHERE l.token_sha256 = p_token_sha256 AND l.revoked_at IS NULL AND l.expires_at > now() AND f.archived_at IS NULL
$$;--> statement-breakpoint
ALTER FUNCTION depot_private.depot_resolve(text) OWNER TO timbak_depot;--> statement-breakpoint
REVOKE ALL ON FUNCTION depot_private.depot_resolve(text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION depot_private.depot_resolve(text) TO timbak_app;--> statement-breakpoint
-- Liste des entreprises à parcourir par le passage « dossiers » (accord de Nicolas du 15/12, même modèle que
-- `fieldjobs_private`) : identifiants seulement. Deux cas : un fichier de moins de 7 jours attend l'avis de
-- l'assistant ; un dossier partagé a encore des pièces à déposer ou à refaire avec un lien actif (relances, PR 2b).
GRANT SELECT ON public.folders, public.folder_pieces, public.folder_files, public.folder_links TO timbak_jobs;--> statement-breakpoint
CREATE POLICY jobs_definer ON public.folders FOR SELECT TO timbak_jobs USING (true);--> statement-breakpoint
CREATE POLICY jobs_definer ON public.folder_pieces FOR SELECT TO timbak_jobs USING (true);--> statement-breakpoint
CREATE POLICY jobs_definer ON public.folder_files FOR SELECT TO timbak_jobs USING (true);--> statement-breakpoint
CREATE POLICY jobs_definer ON public.folder_links FOR SELECT TO timbak_jobs USING (true);--> statement-breakpoint
CREATE SCHEMA folderjobs_private;--> statement-breakpoint
REVOKE ALL ON SCHEMA folderjobs_private FROM PUBLIC;--> statement-breakpoint
GRANT USAGE ON SCHEMA folderjobs_private TO timbak_app;--> statement-breakpoint
CREATE FUNCTION folderjobs_private.orgs_with_folder_work(p_now timestamptz)
RETURNS SETOF uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF coalesce(current_setting('app.role', true), '') <> 'SYSTEM' THEN
    RAISE EXCEPTION 'Réservé à la tâche de fond des dossiers.';
  END IF;
  RETURN QUERY
    SELECT x.org FROM (
      SELECT ff.organization_id AS org FROM public.folder_files ff
      WHERE ff.ai_status IN ('A_FAIRE', 'EN_COURS') AND ff.purged_at IS NULL AND ff.received_at > p_now - interval '7 days'
      UNION
      SELECT f.organization_id FROM public.folders f
      JOIN public.folder_links l ON l.folder_id = f.id AND l.revoked_at IS NULL AND l.expires_at > p_now
      WHERE f.archived_at IS NULL AND f.first_link_shared_at IS NOT NULL
        AND EXISTS (SELECT 1 FROM public.folder_pieces p WHERE p.folder_id = f.id AND p.status IN ('A_DEPOSER', 'A_REFAIRE'))
    ) x
    ORDER BY x.org;
END
$$;--> statement-breakpoint
ALTER FUNCTION folderjobs_private.orgs_with_folder_work(timestamptz) OWNER TO timbak_jobs;--> statement-breakpoint
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA folderjobs_private FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA folderjobs_private TO timbak_app;
