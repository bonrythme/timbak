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
psql -U postgres -d timbak -v ON_ERROR_STOP=1 -f deploy/roles.sql

# 3. Restaurer en flux (rien en clair sur le disque).
age -d -i cle-nicolas.txt ….dump.age | pg_restore --exit-on-error -U postgres -d timbak

# 4. Comparer aux comptes du manifeste.
psql -U postgres -d timbak -c "SELECT count(*) FROM organizations; SELECT count(*) FROM invoices; SELECT count(*) FROM pg_policies;"
```

Effacez ensuite la base de recette (`dropdb -U postgres timbak`).

## Restauration réelle (sinistre)

L'ordre compte : sans les rôles, `pg_restore` perdrait les règles de séparation entre entreprises.

1. Arrêtez `api` et `worker` dans Coolify (la base doit être vide de tout trafic).
2. Base neuve : service `postgres` recréé (volume vide), ou `DROP DATABASE timbak; CREATE DATABASE timbak;` en tant que `postgres`.
3. Rôles : `psql -U postgres -d timbak -v ON_ERROR_STOP=1 -f deploy/roles.sql` (crée les 9 rôles sans connexion).
4. Restauration : `age -d -i cle-nicolas.txt <fichier>.dump.age | pg_restore --exit-on-error -U postgres -d timbak`. Une seule erreur arrête tout : corrigez la cause et recommencez depuis l'étape 2.
5. Mot de passe de l'application (la sauvegarde ne contient aucun mot de passe) :
   ```sql
   ALTER ROLE timbak_app LOGIN PASSWORD '<même valeur que dans APP_DATABASE_URL>';
   ```
6. Démarrez `api`, vérifiez `https://api.timbak.app/health`, puis démarrez `worker`.
7. Ne lancez **pas** `migrate` avant la restauration : il recréerait des tables et `pg_restore` échouerait. Après la restauration, un déploiement normal le relance sans rien changer (migrations déjà appliquées).

Redis n'est pas sauvegardé : un Redis vide ne perd aucun envoi (le filet de sécurité replanifie les actions validées en moins de 2 minutes, ADR-022).

## Si une alerte arrive

- **« Sauvegarde Timbak : échec »** : journaux du service `ops` dans Coolify, puis relancer `timbak-ops backup` à la main.
- **« aucune sauvegarde depuis plus de 26 h »** : la tâche planifiée ne tourne plus, ou l'envoi échoue sans email (serveur arrêté). Vérifier le serveur, puis la tâche.
- **« stockage illisible »** : clé de lecture de la machine de contrôle (expirée, droits retirés) ou compartiment renommé.
- **« Restauration Timbak : échec »** : l'étape est dans l'email. « empreinte » = le fichier stocké ne correspond pas à son manifeste (ne pas l'utiliser, prendre la veille) ; « manifeste » = clé de test changée ou absente ; « restauration » ou « comptes » = faire une restauration manuelle avec votre clé pour comprendre.
- **Pas d'email le lundi** : la machine de contrôle ne tourne plus (ou son email ne part plus).
