CREATE TYPE "public"."tax_activity_type" AS ENUM('NORMAL', 'INTERMEDIAIRE', 'REDUIT', 'PARTICULIER', 'DOM_1_75', 'DOM_1_05', 'VENTE', 'SERVICES_BIC', 'LIBERAL_BNC', 'LIBERAL_CIPAV', 'ARTISAN', 'COMMERCANT', 'LIBERAL');--> statement-breakpoint
CREATE TYPE "public"."tax_kind" AS ENUM('TVA', 'URSSAF_MICRO', 'CFP_MICRO', 'VL_MICRO');--> statement-breakpoint
CREATE TYPE "public"."tax_period" AS ENUM('ALL', 'DOM_P1', 'DOM_P2', 'DOM_P3');--> statement-breakpoint
CREATE TYPE "public"."territory" AS ENUM('FR_METRO', 'REUNION', 'GUADELOUPE', 'MARTINIQUE', 'GUYANE', 'MAYOTTE');--> statement-breakpoint
CREATE TABLE "tax_rates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tax" "tax_kind" NOT NULL,
	"territory" "territory" NOT NULL,
	"activity_type" "tax_activity_type" NOT NULL,
	"period" "tax_period" NOT NULL,
	"effective_from" date NOT NULL,
	"rate_bp" integer,
	"label" text NOT NULL,
	"source_url" text NOT NULL,
	"verified_on" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tax_rates_version_unique" UNIQUE("tax","territory","activity_type","period","effective_from"),
	CONSTRAINT "tax_rates_bp_range" CHECK ("tax_rates"."rate_bp" IS NULL OR "tax_rates"."rate_bp" BETWEEN 0 AND 10000),
	CONSTRAINT "tax_rates_activity_matches_tax" CHECK ((tax = 'TVA' AND activity_type IN ('NORMAL', 'INTERMEDIAIRE', 'REDUIT', 'PARTICULIER', 'DOM_1_75', 'DOM_1_05')) OR (tax = 'URSSAF_MICRO' AND activity_type IN ('VENTE', 'SERVICES_BIC', 'LIBERAL_BNC', 'LIBERAL_CIPAV')) OR (tax = 'VL_MICRO' AND activity_type IN ('VENTE', 'SERVICES_BIC', 'LIBERAL_BNC', 'LIBERAL_CIPAV')) OR (tax = 'CFP_MICRO' AND activity_type IN ('ARTISAN', 'COMMERCANT', 'LIBERAL'))),
	CONSTRAINT "tax_rates_source_https" CHECK ("tax_rates"."source_url" ~ '^https://[^/[:space:]]+\.[^/[:space:]]+'),
	CONSTRAINT "tax_rates_label_not_blank" CHECK (btrim("tax_rates"."label") <> ''),
	CONSTRAINT "tax_rates_period_matches" CHECK (("tax_rates"."period" <> 'ALL') = ("tax_rates"."tax" = 'URSSAF_MICRO' AND "tax_rates"."territory" IN ('REUNION', 'GUADELOUPE', 'MARTINIQUE', 'GUYANE')))
);

--> statement-breakpoint
-- T0.3 : table de référence commune à toutes les entreprises (ADR-020). Pas d'organization_id :
-- elle ne contient aucune donnée d'entreprise. L'API (`timbak_app`) peut seulement la lire.
GRANT SELECT ON tax_rates TO timbak_app;
--> statement-breakpoint
ALTER TABLE tax_rates ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE tax_rates FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY reference_read ON tax_rates FOR SELECT TO timbak_app USING (true);
--> statement-breakpoint
-- Ajout seulement : un taux ne se modifie ni ne se supprime, même par le propriétaire.
-- Une erreur se corrige par une nouvelle ligne datée, dans une nouvelle migration.
CREATE FUNCTION tax_rates_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Les taux ne se modifient pas : ajouter une nouvelle ligne datée.';
END
$$;
--> statement-breakpoint
CREATE TRIGGER tax_rates_no_update_delete BEFORE UPDATE OR DELETE ON tax_rates
  FOR EACH ROW EXECUTE FUNCTION tax_rates_append_only();
--> statement-breakpoint
CREATE TRIGGER tax_rates_no_truncate BEFORE TRUNCATE ON tax_rates
  FOR EACH STATEMENT EXECUTE FUNCTION tax_rates_append_only();
--> statement-breakpoint
-- Toujours actifs, même en mode réplication (session_replication_role = replica).
ALTER TABLE tax_rates ENABLE ALWAYS TRIGGER tax_rates_no_update_delete;
--> statement-breakpoint
ALTER TABLE tax_rates ENABLE ALWAYS TRIGGER tax_rates_no_truncate;
--> statement-breakpoint
-- Taux 2026 vérifiés le 13/12/2026 et validés par Nicolas : identiques à TAX_RATES_2026
-- (packages/shared/src/tax-rates/seed-2026.ts), ce que vérifie tax-rates.integration.test.ts.
INSERT INTO tax_rates (tax, territory, activity_type, period, effective_from, rate_bp, label, source_url, verified_on) VALUES
  ('TVA', 'FR_METRO', 'NORMAL', 'ALL', '2026-01-01', 2000, 'TVA normale', 'https://www.economie.gouv.fr/cedef/les-fiches-pratiques/quels-sont-les-taux-de-tva-en-vigueur-en-france-et-dans-lunion', '2026-12-13'),
  ('TVA', 'FR_METRO', 'INTERMEDIAIRE', 'ALL', '2026-01-01', 1000, 'TVA à 10 % (travaux, restauration, transport…)', 'https://www.economie.gouv.fr/cedef/les-fiches-pratiques/quels-sont-les-taux-de-tva-en-vigueur-en-france-et-dans-lunion', '2026-12-13'),
  ('TVA', 'FR_METRO', 'REDUIT', 'ALL', '2026-01-01', 550, 'TVA à 5,5 % (alimentation, rénovation énergétique…)', 'https://www.economie.gouv.fr/cedef/les-fiches-pratiques/quels-sont-les-taux-de-tva-en-vigueur-en-france-et-dans-lunion', '2026-12-13'),
  ('TVA', 'FR_METRO', 'PARTICULIER', 'ALL', '2026-01-01', 210, 'TVA à 2,1 % (médicaments remboursables, presse…)', 'https://www.economie.gouv.fr/cedef/les-fiches-pratiques/quels-sont-les-taux-de-tva-en-vigueur-en-france-et-dans-lunion', '2026-12-13'),
  ('TVA', 'REUNION', 'NORMAL', 'ALL', '2026-01-01', 850, 'TVA normale', 'https://www.impots.gouv.fr/professionnel/questions/quels-sont-les-differents-taux-de-tva-applicables-dans-les-dom', '2026-12-13'),
  ('TVA', 'REUNION', 'PARTICULIER', 'ALL', '2026-01-01', 210, 'TVA réduite à 2,1 %', 'https://www.impots.gouv.fr/professionnel/questions/quels-sont-les-differents-taux-de-tva-applicables-dans-les-dom', '2026-12-13'),
  ('TVA', 'REUNION', 'DOM_1_75', 'ALL', '2026-01-01', 175, 'TVA à 1,75 % (animaux de boucherie vendus à des particuliers)', 'https://www.impots.gouv.fr/professionnel/questions/quels-sont-les-differents-taux-de-tva-applicables-dans-les-dom', '2026-12-13'),
  ('TVA', 'REUNION', 'DOM_1_75', 'ALL', '2027-01-01', NULL, 'TVA à 1,75 % : réservée aux petits agriculteurs à partir de 2027', 'https://www.impots.gouv.fr/professionnel/questions/quels-sont-les-differents-taux-de-tva-applicables-dans-les-dom', '2026-12-13'),
  ('TVA', 'REUNION', 'DOM_1_05', 'ALL', '2026-01-01', 105, 'TVA à 1,05 % (certains spectacles et journaux)', 'https://www.impots.gouv.fr/professionnel/questions/quels-sont-les-differents-taux-de-tva-applicables-dans-les-dom', '2026-12-13'),
  ('URSSAF_MICRO', 'FR_METRO', 'VENTE', 'ALL', '2026-01-01', 1230, 'Cotisations sociales — vente de marchandises', 'https://www.urssaf.fr/accueil/actualites/taux-cotisations-autoentrepeneur.html', '2026-12-13'),
  ('URSSAF_MICRO', 'FR_METRO', 'SERVICES_BIC', 'ALL', '2026-01-01', 2120, 'Cotisations sociales — services artisanaux ou commerciaux', 'https://www.urssaf.fr/accueil/actualites/taux-cotisations-autoentrepeneur.html', '2026-12-13'),
  ('URSSAF_MICRO', 'FR_METRO', 'LIBERAL_BNC', 'ALL', '2026-01-01', 2560, 'Cotisations sociales — professions libérales', 'https://www.urssaf.fr/accueil/actualites/taux-cotisations-autoentrepeneur.html', '2026-12-13'),
  ('URSSAF_MICRO', 'FR_METRO', 'LIBERAL_CIPAV', 'ALL', '2026-01-01', 2320, 'Cotisations sociales — professions libérales (Cipav)', 'https://www.urssaf.fr/accueil/actualites/taux-cotisations-autoentrepeneur.html', '2026-12-13'),
  ('URSSAF_MICRO', 'REUNION', 'VENTE', 'DOM_P1', '2026-01-01', 210, 'Cotisations sociales — vente de marchandises, 1re période', 'https://bpifrance-creation.fr/encyclopedie/micro-entreprise-regime-auto-entrepreneur/fiscal-social-comptable/regime-social-du', '2026-12-13'),
  ('URSSAF_MICRO', 'REUNION', 'VENTE', 'DOM_P2', '2026-01-01', 620, 'Cotisations sociales — vente de marchandises, 2e période', 'https://bpifrance-creation.fr/encyclopedie/micro-entreprise-regime-auto-entrepreneur/fiscal-social-comptable/regime-social-du', '2026-12-13'),
  ('URSSAF_MICRO', 'REUNION', 'VENTE', 'DOM_P3', '2026-01-01', 820, 'Cotisations sociales — vente de marchandises, à partir de la 4e année', 'https://bpifrance-creation.fr/encyclopedie/micro-entreprise-regime-auto-entrepreneur/fiscal-social-comptable/regime-social-du', '2026-12-13'),
  ('URSSAF_MICRO', 'REUNION', 'SERVICES_BIC', 'DOM_P1', '2026-01-01', 360, 'Cotisations sociales — services artisanaux ou commerciaux, 1re période', 'https://bpifrance-creation.fr/encyclopedie/micro-entreprise-regime-auto-entrepreneur/fiscal-social-comptable/regime-social-du', '2026-12-13'),
  ('URSSAF_MICRO', 'REUNION', 'SERVICES_BIC', 'DOM_P2', '2026-01-01', 1060, 'Cotisations sociales — services artisanaux ou commerciaux, 2e période', 'https://bpifrance-creation.fr/encyclopedie/micro-entreprise-regime-auto-entrepreneur/fiscal-social-comptable/regime-social-du', '2026-12-13'),
  ('URSSAF_MICRO', 'REUNION', 'SERVICES_BIC', 'DOM_P3', '2026-01-01', 1420, 'Cotisations sociales — services artisanaux ou commerciaux, à partir de la 4e année', 'https://bpifrance-creation.fr/encyclopedie/micro-entreprise-regime-auto-entrepreneur/fiscal-social-comptable/regime-social-du', '2026-12-13'),
  ('URSSAF_MICRO', 'REUNION', 'LIBERAL_BNC', 'DOM_P1', '2026-01-01', 430, 'Cotisations sociales — professions libérales, 1re période', 'https://bpifrance-creation.fr/encyclopedie/micro-entreprise-regime-auto-entrepreneur/fiscal-social-comptable/regime-social-du', '2026-12-13'),
  ('URSSAF_MICRO', 'REUNION', 'LIBERAL_BNC', 'DOM_P2', '2026-01-01', 1280, 'Cotisations sociales — professions libérales, 2e période', 'https://bpifrance-creation.fr/encyclopedie/micro-entreprise-regime-auto-entrepreneur/fiscal-social-comptable/regime-social-du', '2026-12-13'),
  ('URSSAF_MICRO', 'REUNION', 'LIBERAL_BNC', 'DOM_P3', '2026-01-01', 1710, 'Cotisations sociales — professions libérales, à partir de la 4e année', 'https://bpifrance-creation.fr/encyclopedie/micro-entreprise-regime-auto-entrepreneur/fiscal-social-comptable/regime-social-du', '2026-12-13'),
  ('URSSAF_MICRO', 'REUNION', 'LIBERAL_CIPAV', 'DOM_P1', '2026-01-01', 780, 'Cotisations sociales — professions libérales (Cipav), 1re période', 'https://bpifrance-creation.fr/encyclopedie/micro-entreprise-regime-auto-entrepreneur/fiscal-social-comptable/regime-social-du', '2026-12-13'),
  ('URSSAF_MICRO', 'REUNION', 'LIBERAL_CIPAV', 'DOM_P2', '2026-01-01', 1160, 'Cotisations sociales — professions libérales (Cipav), 2e période', 'https://bpifrance-creation.fr/encyclopedie/micro-entreprise-regime-auto-entrepreneur/fiscal-social-comptable/regime-social-du', '2026-12-13'),
  ('URSSAF_MICRO', 'REUNION', 'LIBERAL_CIPAV', 'DOM_P3', '2026-01-01', 1550, 'Cotisations sociales — professions libérales (Cipav), à partir de la 4e année', 'https://bpifrance-creation.fr/encyclopedie/micro-entreprise-regime-auto-entrepreneur/fiscal-social-comptable/regime-social-du', '2026-12-13'),
  ('CFP_MICRO', 'FR_METRO', 'ARTISAN', 'ALL', '2026-01-01', 30, 'Formation professionnelle — artisan', 'https://www.economie.gouv.fr/entreprises/gerer-sa-micro-entreprise/micro-entreprises-quel-est-le-montant-de-vos-cotisations-sociales', '2026-12-13'),
  ('CFP_MICRO', 'FR_METRO', 'COMMERCANT', 'ALL', '2026-01-01', 10, 'Formation professionnelle — commerçant', 'https://www.economie.gouv.fr/entreprises/gerer-sa-micro-entreprise/micro-entreprises-quel-est-le-montant-de-vos-cotisations-sociales', '2026-12-13'),
  ('CFP_MICRO', 'FR_METRO', 'LIBERAL', 'ALL', '2026-01-01', 20, 'Formation professionnelle — profession libérale', 'https://www.economie.gouv.fr/entreprises/gerer-sa-micro-entreprise/micro-entreprises-quel-est-le-montant-de-vos-cotisations-sociales', '2026-12-13'),
  ('CFP_MICRO', 'REUNION', 'ARTISAN', 'ALL', '2026-01-01', 30, 'Formation professionnelle — artisan', 'https://www.economie.gouv.fr/entreprises/gerer-sa-micro-entreprise/micro-entreprises-quel-est-le-montant-de-vos-cotisations-sociales', '2026-12-13'),
  ('CFP_MICRO', 'REUNION', 'COMMERCANT', 'ALL', '2026-01-01', 10, 'Formation professionnelle — commerçant', 'https://www.economie.gouv.fr/entreprises/gerer-sa-micro-entreprise/micro-entreprises-quel-est-le-montant-de-vos-cotisations-sociales', '2026-12-13'),
  ('CFP_MICRO', 'REUNION', 'LIBERAL', 'ALL', '2026-01-01', 20, 'Formation professionnelle — profession libérale', 'https://www.economie.gouv.fr/entreprises/gerer-sa-micro-entreprise/micro-entreprises-quel-est-le-montant-de-vos-cotisations-sociales', '2026-12-13'),
  ('VL_MICRO', 'FR_METRO', 'VENTE', 'ALL', '2026-01-01', 100, 'Impôt payé avec les cotisations — vente de marchandises', 'https://entreprendre.service-public.gouv.fr/vosdroits/F36232', '2026-12-13'),
  ('VL_MICRO', 'FR_METRO', 'SERVICES_BIC', 'ALL', '2026-01-01', 170, 'Impôt payé avec les cotisations — services artisanaux ou commerciaux', 'https://entreprendre.service-public.gouv.fr/vosdroits/F36232', '2026-12-13'),
  ('VL_MICRO', 'FR_METRO', 'LIBERAL_BNC', 'ALL', '2026-01-01', 220, 'Impôt payé avec les cotisations — professions libérales', 'https://entreprendre.service-public.gouv.fr/vosdroits/F36232', '2026-12-13'),
  ('VL_MICRO', 'FR_METRO', 'LIBERAL_CIPAV', 'ALL', '2026-01-01', 220, 'Impôt payé avec les cotisations — professions libérales (Cipav)', 'https://entreprendre.service-public.gouv.fr/vosdroits/F36232', '2026-12-13'),
  ('VL_MICRO', 'REUNION', 'VENTE', 'ALL', '2026-01-01', 100, 'Impôt payé avec les cotisations — vente de marchandises', 'https://entreprendre.service-public.gouv.fr/vosdroits/F36232', '2026-12-13'),
  ('VL_MICRO', 'REUNION', 'SERVICES_BIC', 'ALL', '2026-01-01', 170, 'Impôt payé avec les cotisations — services artisanaux ou commerciaux', 'https://entreprendre.service-public.gouv.fr/vosdroits/F36232', '2026-12-13'),
  ('VL_MICRO', 'REUNION', 'LIBERAL_BNC', 'ALL', '2026-01-01', 220, 'Impôt payé avec les cotisations — professions libérales', 'https://entreprendre.service-public.gouv.fr/vosdroits/F36232', '2026-12-13'),
  ('VL_MICRO', 'REUNION', 'LIBERAL_CIPAV', 'ALL', '2026-01-01', 220, 'Impôt payé avec les cotisations — professions libérales (Cipav)', 'https://entreprendre.service-public.gouv.fr/vosdroits/F36232', '2026-12-13');
