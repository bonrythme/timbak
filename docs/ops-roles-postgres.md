# Rôles PostgreSQL en production (T0.2, ADR-019)

L'isolation entre entreprises repose sur des rôles PostgreSQL (liste complète des rôles sans connexion : `deploy/roles.sql`). Aucun mot de passe n'est écrit dans le dépôt.

| Rôle | Peut se connecter | Rôle |
|---|---|---|
| administrateur `postgres` | oui | Crée les tables et les rôles (service `migrate`), fait les sauvegardes (service `ops`) : `ADMIN_DATABASE_URL`, réservé à ces deux services. Jamais utilisé par l'API ni par le worker. Doit s'appeler `postgres` en production (la restauration de contrôle recrée la base sous ce nom). |
| `timbak_app` | oui | Utilisé par l'API **et le worker** (`APP_DATABASE_URL`). Ni administrateur, ni exempté de RLS, ne possède aucune table. |
| `timbak_auth` | non | Propriétaire des 5 fonctions `auth_private.*` (connexion avant que l'entreprise soit connue). Créé par la migration. |
| `timbak_jobs` | non | Propriétaire des 2 fonctions `actions_private.*` du filet de sécurité des actions à valider (T1.2, ADR-022) : ne lit que les actions en attente d'envoi et ne peut que marquer un envoi « non confirmé ». Créé par la migration. |

## Mise en place (une fois, sur le serveur PostgreSQL de Coolify)

1. Les migrations tournent dans le service `migrate` (`timbak-ops migrate`, avec `ADMIN_DATABASE_URL`, utilisateur administrateur `postgres`) avant chaque démarrage de l'API et du worker (T4.3 1a, procédure complète : `docs/ops-deploiement.md`). C'est nécessaire : les migrations créent les rôles `timbak_app` et `timbak_auth`, fixent leurs attributs et transfèrent la propriété des fonctions. La migration crée `timbak_app` sans connexion.
2. Donner un mot de passe fort à `timbak_app`, en dehors du dépôt (dans `psql -U postgres -d timbak`, `\password` évite que la valeur reste dans l'historique ou les journaux) :
   ```
   ALTER ROLE timbak_app LOGIN;
   \password timbak_app
   ```
3. Dans Coolify, variables de l'API : `APP_DATABASE_URL` (avec `timbak_app`), `AUTH_SECRET` (64 caractères aléatoires), `BREVO_API_KEY`, `EMAIL_FROM`, `REDIS_URL`, `APP_ORIGINS`, `TRUST_PROXY=1` (un seul proxy devant l'API), `NODE_ENV=production`. Ne jamais définir `EMAIL_MODE=console` en production (l'API refuse de démarrer).
4. Vérifier : `pnpm test:integration` sur une base de recette doit passer (garde-fou RLS compris).

## Table des taux fiscaux (T0.3, ADR-020)

`tax_rates` est commune à toutes les entreprises et en lecture seule pour `timbak_app`. Personne ne peut modifier ni supprimer une ligne (déclencheur). Pour un changement de loi : ajouter les nouvelles lignes datées dans `packages/shared/src/tax-rates/` **et** dans une nouvelle migration, puis `pnpm db:migrate`. **Avant chaque 1er janvier**, revérifier tous les taux sur les sources officielles et ajouter les lignes de l'année (le test d'égalité base/code devra alors couvrir toutes les années semées).

## Redis et worker (T1.2, ADR-022)

Le worker (service `worker`, `tsx src/worker.ts`) tourne à côté de l'API, avec les mêmes variables (`APP_DATABASE_URL`, donc `timbak_app` : les rôles `timbak_jobs`, `timbak_auth`… sont sans connexion et ne servent que de propriétaires de fonctions). Au démarrage en production, l'API et le worker refusent un Redis sans AOF ou avec éviction. Redis : persistance AOF activée et `maxmemory-policy noeviction`. Un Redis vidé ne perd aucun envoi : le filet de sécurité replanifie les actions validées en moins de 2 minutes.

## Sauvegardes (ADR-012)

`pg_dump` doit tourner avec l'utilisateur administrateur : la RLS est forcée sur toutes les tables, un autre utilisateur obtiendrait des sauvegardes vides ou une erreur. Sauvegarde, contrôle et restauration : `docs/ops-backup.md` (ADR-047). Une sauvegarde ne contient pas les rôles : `deploy/roles.sql` les recrée avant toute restauration (le test `deploy-files.test.ts` vérifie qu'il couvre chaque `CREATE ROLE` des migrations).

## À ne jamais faire

- Donner `BYPASSRLS` ou `SUPERUSER` à `timbak_app`, `timbak_auth` ou `timbak_jobs`.
- Faire tourner l'API avec l'utilisateur propriétaire.
- Changer `AUTH_SECRET` sans prévenir : les codes en cours deviennent invalides (les sessions, elles, restent valides).
