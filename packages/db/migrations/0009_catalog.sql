CREATE TYPE "public"."catalog_kind" AS ENUM('ARTICLE', 'PRESTATION');--> statement-breakpoint
CREATE TYPE "public"."stock_movement_kind" AS ENUM('RECEPTION', 'RECOMPTE', 'RESERVATION', 'LIBERATION', 'SORTIE_RESERVEE', 'SORTIE_DIRECTE');--> statement-breakpoint
CREATE TYPE "public"."stock_unit" AS ENUM('PIECE', 'HEURE', 'JOUR', 'M2', 'M3', 'METRE', 'KG', 'LITRE', 'FORFAIT');--> statement-breakpoint
CREATE TABLE "catalog_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"kind" "catalog_kind" NOT NULL,
	"label" text NOT NULL,
	"reference" text,
	"unit" "stock_unit" NOT NULL,
	"unit_price_cents" integer NOT NULL,
	"vat_category" "tax_activity_type" NOT NULL,
	"purchase_price_cents" integer,
	"archived_at" timestamp with time zone,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "catalog_items_label" CHECK (char_length("catalog_items"."label") BETWEEN 1 AND 120 AND "catalog_items"."label" !~ '[[:cntrl:]]'),
	CONSTRAINT "catalog_items_reference" CHECK ("catalog_items"."reference" IS NULL OR (char_length("catalog_items"."reference") BETWEEN 1 AND 40 AND "catalog_items"."reference" !~ '[[:cntrl:]]')),
	CONSTRAINT "catalog_items_prices" CHECK ("catalog_items"."unit_price_cents" BETWEEN 0 AND 100000000 AND ("catalog_items"."purchase_price_cents" IS NULL OR "catalog_items"."purchase_price_cents" BETWEEN 0 AND 100000000)),
	CONSTRAINT "catalog_items_vat" CHECK ("catalog_items"."vat_category" IN ('NORMAL', 'INTERMEDIAIRE', 'REDUIT', 'PARTICULIER', 'DOM_1_75', 'DOM_1_05'))
);
--> statement-breakpoint
CREATE TABLE "stock_levels" (
	"organization_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"physical_milli" bigint DEFAULT 0 NOT NULL,
	"reserved_milli" bigint DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_levels_pk" PRIMARY KEY("organization_id","item_id"),
	CONSTRAINT "stock_levels_reserved_non_negative" CHECK ("stock_levels"."reserved_milli" >= 0),
	CONSTRAINT "stock_levels_bounds" CHECK (abs("stock_levels"."physical_milli") <= 1000000000 AND "stock_levels"."reserved_milli" <= 1000000000)
);
--> statement-breakpoint
CREATE TABLE "stock_movements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"kind" "stock_movement_kind" NOT NULL,
	"physical_delta_milli" bigint NOT NULL,
	"reserved_delta_milli" bigint NOT NULL,
	"note" text,
	"source_kind" text,
	"source_id" uuid,
	"user_id" uuid,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_movements_signs" CHECK (CASE "stock_movements"."kind"
        WHEN 'RECEPTION' THEN "stock_movements"."physical_delta_milli" > 0 AND "stock_movements"."reserved_delta_milli" = 0
        WHEN 'RECOMPTE' THEN "stock_movements"."reserved_delta_milli" = 0
        WHEN 'RESERVATION' THEN "stock_movements"."physical_delta_milli" = 0 AND "stock_movements"."reserved_delta_milli" > 0
        WHEN 'LIBERATION' THEN "stock_movements"."physical_delta_milli" = 0 AND "stock_movements"."reserved_delta_milli" < 0
        WHEN 'SORTIE_RESERVEE' THEN "stock_movements"."physical_delta_milli" < 0 AND "stock_movements"."reserved_delta_milli" = "stock_movements"."physical_delta_milli"
        WHEN 'SORTIE_DIRECTE' THEN "stock_movements"."physical_delta_milli" < 0 AND "stock_movements"."reserved_delta_milli" = 0
      END),
	CONSTRAINT "stock_movements_bounds" CHECK (abs("stock_movements"."physical_delta_milli") <= 2000000000 AND abs("stock_movements"."reserved_delta_milli") <= 1000000000),
	CONSTRAINT "stock_movements_note" CHECK ("stock_movements"."note" IS NULL OR (char_length("stock_movements"."note") <= 200 AND "stock_movements"."note" !~ '[[:cntrl:]]')),
	CONSTRAINT "stock_movements_source" CHECK (("stock_movements"."source_kind" IS NULL) = ("stock_movements"."source_id" IS NULL) AND ("stock_movements"."source_kind" IS NULL OR "stock_movements"."source_kind" IN ('DEVIS', 'FACTURE')))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "catalog_items_org_id_uq" ON "catalog_items" USING btree ("organization_id","id");--> statement-breakpoint
ALTER TABLE "catalog_items" ADD CONSTRAINT "catalog_items_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_items" ADD CONSTRAINT "catalog_items_creator_same_org_fk" FOREIGN KEY ("organization_id","created_by") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_levels" ADD CONSTRAINT "stock_levels_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_levels" ADD CONSTRAINT "stock_levels_item_same_org_fk" FOREIGN KEY ("organization_id","item_id") REFERENCES "public"."catalog_items"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_item_same_org_fk" FOREIGN KEY ("organization_id","item_id") REFERENCES "public"."catalog_items"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_user_same_org_fk" FOREIGN KEY ("organization_id","user_id") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "catalog_items_org_label_uq" ON "catalog_items" USING btree ("organization_id",lower("label")) WHERE "catalog_items"."archived_at" IS NULL;--> statement-breakpoint
CREATE INDEX "stock_movements_item_at_idx" ON "stock_movements" USING btree ("organization_id","item_id","at");--> statement-breakpoint
-- T2.1 : catalogue et stock (ADR-025). L'API lit, ajoute et modifie les fiches (jamais de suppression : archivage),
-- ajoute des mouvements (jamais de modification ni de suppression) et ne peut pas écrire les soldes.
GRANT SELECT, INSERT ON catalog_items TO timbak_app;--> statement-breakpoint
GRANT UPDATE (kind, label, reference, unit, unit_price_cents, vat_category, purchase_price_cents, archived_at, updated_at) ON catalog_items TO timbak_app;--> statement-breakpoint
GRANT SELECT, INSERT ON stock_movements TO timbak_app;--> statement-breakpoint
GRANT SELECT ON stock_levels TO timbak_app;--> statement-breakpoint
ALTER TABLE catalog_items ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE catalog_items FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE stock_movements ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE stock_movements FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE stock_levels ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE stock_levels FORCE ROW LEVEL SECURITY;--> statement-breakpoint
-- Double condition : bonne entreprise ET (dirigeant OU tâche de fond). Un salarié ne lit ni n'écrit rien en T2.1.
CREATE POLICY org_admin_or_system ON catalog_items FOR ALL TO timbak_app
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) IN ('ADMIN', 'SYSTEM'))
  WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) IN ('ADMIN', 'SYSTEM'));--> statement-breakpoint
CREATE POLICY org_admin_or_system ON stock_movements FOR ALL TO timbak_app
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) IN ('ADMIN', 'SYSTEM'))
  WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) IN ('ADMIN', 'SYSTEM'));--> statement-breakpoint
-- Soldes : l'API n'a que la lecture (aucun droit d'écriture accordé) ; la politique couvre tout par prudence.
CREATE POLICY org_admin_or_system ON stock_levels FOR ALL TO timbak_app
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) IN ('ADMIN', 'SYSTEM'))
  WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid AND current_setting('app.role', true) IN ('ADMIN', 'SYSTEM'));--> statement-breakpoint
-- Historique en ajout seulement, même pour le propriétaire de la base et en mode réplication.
CREATE FUNCTION stock_movements_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'L''historique du stock est en ajout seulement.';
END
$$;--> statement-breakpoint
CREATE TRIGGER stock_movements_no_change BEFORE UPDATE OR DELETE ON stock_movements
  FOR EACH ROW EXECUTE FUNCTION stock_movements_append_only();--> statement-breakpoint
CREATE TRIGGER stock_movements_no_truncate BEFORE TRUNCATE ON stock_movements
  FOR EACH STATEMENT EXECUTE FUNCTION stock_movements_append_only();--> statement-breakpoint
ALTER TABLE stock_movements ENABLE ALWAYS TRIGGER stock_movements_no_change;--> statement-breakpoint
ALTER TABLE stock_movements ENABLE ALWAYS TRIGGER stock_movements_no_truncate;--> statement-breakpoint
CREATE TRIGGER catalog_items_no_truncate BEFORE TRUNCATE ON catalog_items
  FOR EACH STATEMENT EXECUTE FUNCTION stock_movements_append_only();--> statement-breakpoint
ALTER TABLE catalog_items ENABLE ALWAYS TRIGGER catalog_items_no_truncate;--> statement-breakpoint
-- Un mouvement ne vise qu'un article compté en stock, et respecte les unités entières (pièce, forfait).
CREATE FUNCTION stock_movements_check_item() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_kind catalog_kind;
  v_unit stock_unit;
BEGIN
  SELECT kind, unit INTO v_kind, v_unit FROM public.catalog_items WHERE organization_id = NEW.organization_id AND id = NEW.item_id;
  IF v_kind IS DISTINCT FROM 'ARTICLE' THEN
    RAISE EXCEPTION 'Mouvement de stock refusé : ce n''est pas un article compté en stock.';
  END IF;
  IF v_unit IN ('PIECE', 'FORFAIT') AND (NEW.physical_delta_milli % 1000 <> 0 OR NEW.reserved_delta_milli % 1000 <> 0) THEN
    RAISE EXCEPTION 'Mouvement de stock refusé : unité entière.';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER stock_movements_item_guard BEFORE INSERT ON stock_movements
  FOR EACH ROW EXECUTE FUNCTION stock_movements_check_item();--> statement-breakpoint
ALTER TABLE stock_movements ENABLE ALWAYS TRIGGER stock_movements_item_guard;--> statement-breakpoint
-- Type et unité d'une fiche figés dès qu'un mouvement existe (le sens des quantités ne doit pas changer).
CREATE FUNCTION catalog_items_freeze_kind_unit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.kind IS DISTINCT FROM OLD.kind OR NEW.unit IS DISTINCT FROM OLD.unit)
     AND EXISTS (SELECT 1 FROM public.stock_movements WHERE organization_id = OLD.organization_id AND item_id = OLD.id) THEN
    RAISE EXCEPTION 'Type et unité non modifiables : cet article a déjà des mouvements de stock.';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER catalog_items_freeze BEFORE UPDATE ON catalog_items
  FOR EACH ROW EXECUTE FUNCTION catalog_items_freeze_kind_unit();--> statement-breakpoint
ALTER TABLE catalog_items ENABLE ALWAYS TRIGGER catalog_items_freeze;--> statement-breakpoint
-- Soldes : écrits seulement par ce déclencheur, qui appartient au rôle sans connexion `timbak_stock`
-- (non exempté de RLS, politique limitée à l'entreprise déclarée dans la transaction).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'timbak_stock') THEN
    CREATE ROLE timbak_stock NOLOGIN;
  END IF;
END
$$;--> statement-breakpoint
ALTER ROLE timbak_stock NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO timbak_stock;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON public.stock_levels TO timbak_stock;--> statement-breakpoint
CREATE POLICY stock_trigger ON public.stock_levels FOR ALL TO timbak_stock
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE FUNCTION stock_movements_apply() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  -- La ligne à zéro d'abord : un contrôle porterait sinon sur l'écart seul (ex. une libération négative).
  INSERT INTO public.stock_levels (organization_id, item_id) VALUES (NEW.organization_id, NEW.item_id)
  ON CONFLICT (organization_id, item_id) DO NOTHING;
  UPDATE public.stock_levels
    SET physical_milli = physical_milli + NEW.physical_delta_milli,
        reserved_milli = reserved_milli + NEW.reserved_delta_milli,
        updated_at = now()
    WHERE organization_id = NEW.organization_id AND item_id = NEW.item_id;
  RETURN NULL;
END
$$;--> statement-breakpoint
ALTER FUNCTION stock_movements_apply() OWNER TO timbak_stock;--> statement-breakpoint
REVOKE ALL ON FUNCTION stock_movements_apply() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER stock_movements_apply_level AFTER INSERT ON stock_movements
  FOR EACH ROW EXECUTE FUNCTION stock_movements_apply();--> statement-breakpoint
ALTER TABLE stock_movements ENABLE ALWAYS TRIGGER stock_movements_apply_level;
