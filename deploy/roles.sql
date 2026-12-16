-- Rôles à recréer AVANT pg_restore dans une base neuve (restauration mensuelle, sinistre ; T4.3 1a, ADR-047).
-- pg_dump ne sauvegarde pas les rôles : sans eux, les politiques par entreprise et les fonctions protégées
-- ne se restaurent pas. Même liste et mêmes attributs que les migrations (vérifié par deploy-files.test.ts).
-- Rejouable : un rôle qui existe déjà (restauration à côté de la base, sur le même serveur) est laissé tel quel.
-- Aucun mot de passe : après restauration, ALTER ROLE timbak_app LOGIN PASSWORD … (docs/ops-backup.md).
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'timbak_app') THEN CREATE ROLE timbak_app NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'timbak_auth') THEN CREATE ROLE timbak_auth NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'timbak_jobs') THEN CREATE ROLE timbak_jobs NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'timbak_stock') THEN CREATE ROLE timbak_stock NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'timbak_einvoice') THEN CREATE ROLE timbak_einvoice NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'timbak_field_profile') THEN CREATE ROLE timbak_field_profile NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'timbak_depot') THEN CREATE ROLE timbak_depot NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'timbak_agenda') THEN CREATE ROLE timbak_agenda NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'timbak_requests') THEN CREATE ROLE timbak_requests NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE; END IF; END $$;
