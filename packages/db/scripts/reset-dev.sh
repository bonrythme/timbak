#!/usr/bin/env bash
# DÉVELOPPEMENT UNIQUEMENT : efface la base locale puis rejoue toutes les migrations.
set -euo pipefail
URL="${DATABASE_URL:-postgres://timbak:timbak@localhost:5432/timbak}"
case "$URL" in *localhost*|*127.0.0.1*) ;; *) echo "Refusé : base non locale."; exit 1;; esac
psql "$URL" -q -v ON_ERROR_STOP=1 -c "drop schema if exists auth_private cascade; drop schema if exists actions_private cascade; drop schema if exists einvoice_private cascade; drop schema if exists reminders_private cascade; drop schema if exists field_private cascade; drop schema if exists fieldjobs_private cascade; drop schema if exists depot_private cascade; drop schema if exists folderjobs_private cascade; drop schema if exists calendar_private cascade; drop schema if exists request_private cascade; drop schema if exists conservation_private cascade; drop schema if exists drizzle cascade; drop schema public cascade; create schema public;"
