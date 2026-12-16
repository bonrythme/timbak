-- Rôles à recréer AVANT pg_restore dans une base neuve (restauration mensuelle, sinistre ; T4.3 1a, ADR-047).
-- pg_dump ne sauvegarde pas les rôles : sans eux, les politiques par entreprise et les fonctions protégées
-- ne se restaurent pas. Même liste et mêmes attributs que les migrations (vérifié par deploy-files.test.ts).
-- Aucun mot de passe : après restauration, ALTER ROLE timbak_app LOGIN PASSWORD … (docs/ops-backup.md).
CREATE ROLE timbak_app NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
CREATE ROLE timbak_auth NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
CREATE ROLE timbak_jobs NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
CREATE ROLE timbak_stock NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
CREATE ROLE timbak_einvoice NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
CREATE ROLE timbak_field_profile NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
CREATE ROLE timbak_depot NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
CREATE ROLE timbak_agenda NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
CREATE ROLE timbak_requests NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
