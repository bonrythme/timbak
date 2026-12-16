# Sauvegardes et restauration (T4.3 1a, ADR-047, ADR-012)

## Ce qui tourne tout seul

| Quand (heure de Paris) | Où | Quoi |
|---|---|---|
| Chaque nuit, 03:30 | serveur, tâche Coolify `timbak-ops backup` | copie complète de la base (`pg_dump`, un seul instantané), chiffrée pour vos deux clés, envoyée au compartiment ; le manifeste (empreinte, taille, comptes) part en dernier. Échec → email « Sauvegarde Timbak : échec ». |
| Chaque jour, 09:00 | machine de contrôle, `ops watch` | alerte si aucune sauvegarde **complète** (fichier + manifeste) depuis plus de 26 h, ou si le stockage est illisible. Le lundi : « tout va bien ». |
| Le 1er du mois, 05:00 | machine de contrôle, `ops restore-check` | restaure la dernière sauvegarde dans une base jetable et compare les comptes au manifeste. Email « Restauration Timbak : OK » ou « échec ». |

Chaque sauvegarde reste 30 jours dans le compartiment, sans que personne (ni le serveur, ni vous) puisse l'effacer ou la remplacer avant.

## Restauration manuelle (chaque trimestre, avec votre clé)

Pour vérifier que **votre** clé fonctionne, sur une machine de recette (jamais la production) avec PostgreSQL 16, `age` et une copie du dépôt :

```sh
# 1. Télécharger la dernière paire (fichier + manifeste) du jour voulu depuis la console Scaleway.
age -d -i cle-nicolas.txt ….manifest.age          # affiche le manifeste : comptes, empreinte, taille
sha256sum ….dump.age                              # doit égaler dumpSha256 du manifeste

# 2. Base vide, utilisateur administrateur nommé postgres.
createdb -U postgres timbak
psql -U postgres -d timbak -v ON_ERROR_STOP=1 -f deploy/roles.sql   # rejouable

# 3. Restaurer en flux (rien en clair sur le disque).
age -d -i cle-nicolas.txt ….dump.age | pg_restore --exit-on-error -U postgres -d timbak

# 4. Comparer aux comptes du manifeste.
psql -U postgres -d timbak -c "SELECT count(*) FROM organizations; SELECT count(*) FROM invoices; SELECT count(*) FROM pg_policies;"
```

Effacez ensuite la base de recette (`dropdb -U postgres timbak`).

## Restauration réelle (sinistre)

Principe : on restaure **à côté** (base `timbak_restaure`), on vérifie, puis on échange les noms. La base abîmée n'est jamais effacée avant que la copie soit prouvée bonne. Même procédure sur le serveur actuel ou sur un serveur neuf (sur un serveur neuf, déployez d'abord normalement : le service `migrate` crée une base vide et les rôles, sans gêner la suite).

Votre clé privée ne va sur aucun serveur : le déchiffrement se fait **sur votre ordinateur**, la copie en clair passe seulement par le tuyau SSH. Notez le nom du conteneur PostgreSQL (`ssh vps docker ps`, nom qui contient `postgres`) : `<pg>` ci-dessous.

1. **Avant tout, mesurez ce qui sera perdu.** La copie date de 03:30 : tout ce qui a été fait depuis disparaît. En particulier, une facture émise depuis aurait son numéro réattribué à une autre (trou ou doublon interdits) et les actions validées depuis (emails, relances) peuvent repartir. Notez, depuis Brevo et SuperPDP, les factures et les envois de la journée avant de continuer.
2. Dans Coolify, **arrêtez `api` et `worker`** (laissez `postgres` tourner).
3. Base à côté et rôles (`deploy/roles.sql` se rejoue sans erreur : les rôles existants sont gardés) :
   ```sh
   ssh vps docker exec <pg> createdb -U postgres timbak_restaure
   ssh vps docker exec -i <pg> psql -U postgres -d timbak_restaure -v ON_ERROR_STOP=1 < deploy/roles.sql
   ```
4. Restauration en flux, depuis votre ordinateur (rien en clair sur aucun disque) :
   ```sh
   age -d -i cle-nicolas.txt <fichier>.dump.age | ssh vps docker exec -i <pg> pg_restore --exit-on-error -U postgres -d timbak_restaure
   ```
   Une seule erreur arrête tout : `dropdb -U postgres timbak_restaure` puis recommencez à l'étape 3 après avoir corrigé la cause.
5. Comparez aux comptes du manifeste (`age -d -i cle-nicolas.txt <fichier>.manifest.age`) :
   ```sh
   ssh vps docker exec <pg> psql -U postgres -d timbak_restaure -c "SELECT (SELECT count(*) FROM organizations), (SELECT count(*) FROM invoices), (SELECT count(*) FROM pg_policies)"
   ```
6. Échange des noms (aucune connexion ouverte sur les deux bases) :
   ```sh
   ssh vps docker exec <pg> psql -U postgres -d postgres -c "ALTER DATABASE timbak RENAME TO timbak_abimee" -c "ALTER DATABASE timbak_restaure RENAME TO timbak"
   ```
7. Serveur neuf seulement : `timbak_app` a déjà son mot de passe si `migrate` et l'étape 4.6 de `docs/ops-deploiement.md` ont été faites ; sinon, `ALTER ROLE timbak_app LOGIN;` puis `\password timbak_app` (même valeur que dans `APP_DATABASE_URL`).
8. Démarrez `api`, vérifiez `https://api.timbak.app/health`. **Avant de démarrer `worker`**, reprenez la liste de l'étape 1 : actions validées qui repartiraient, factures à refaire. Puis démarrez `worker`. Un redéploiement relance `migrate` sans rien changer (la copie contient la liste des migrations appliquées).
9. Gardez `timbak_abimee` quelques jours, puis `dropdb -U postgres timbak_abimee`.

Redis n'est pas sauvegardé : un Redis vide ne perd aucun envoi (le filet de sécurité replanifie les actions validées en moins de 2 minutes, ADR-022).

## Si une alerte arrive

- **« Sauvegarde Timbak : échec »** : journaux du service `ops` dans Coolify, puis relancer `timbak-ops backup` à la main.
- **« aucune sauvegarde depuis plus de 26 h »** : la tâche planifiée ne tourne plus, ou l'envoi échoue sans email (serveur arrêté). Vérifier le serveur, puis la tâche.
- **« stockage illisible »** : clé de lecture de la machine de contrôle (expirée, droits retirés) ou compartiment renommé.
- **« Restauration Timbak : échec »** : l'étape est dans l'email. « empreinte » = le fichier stocké ne correspond pas à son manifeste (ne pas l'utiliser, prendre la veille) ; « manifeste » = clé de test changée ou absente ; « restauration » ou « comptes » = faire une restauration manuelle avec votre clé pour comprendre.
- **Pas d'email le lundi** : la machine de contrôle ne tourne plus (ou son email ne part plus).
