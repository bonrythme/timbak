# Mettre Timbak en service (T4.3 1a, ADR-047)

Pas à pas pour Nicolas. Deux machines Scaleway à Paris : le **serveur** (Coolify, la production) et la **machine de contrôle** (petite, autonome : elle vérifie les sauvegardes chaque jour et les restaure chaque mois). Aucun mot de passe ni clé n'est écrit dans le dépôt : tout va dans les variables de Coolify ou dans un fichier de la machine de contrôle.

Les vérifications marquées **[à vérifier]** n'ont pas pu être faites depuis le bac à sable : leur résultat va dans ADR-047.

---

## 1. Scaleway

### 1.1 Deux instances (région Paris, `fr-par`)

| Machine | Rôle | Taille indicative |
|---|---|---|
| `timbak-prod` | Coolify : base, Redis, API, worker, tâche de sauvegarde | 4 Go de mémoire au moins |
| `timbak-controle` | Docker seul : contrôle quotidien et restauration mensuelle | 2 Go, disque ≥ 3 × la taille de la base |

Mettez les deux machines à jour automatiquement (mises à jour de sécurité) et n'ouvrez sur `timbak-controle` **que** SSH (aucun port web).

### 1.2 Le compartiment des sauvegardes : d'abord un compartiment d'essai

Le compartiment garde chaque sauvegarde **30 jours sans que personne puisse l'effacer ni la remplacer**, même avec la clé du serveur (verrouillage « COMPLIANCE »). Un tel verrouillage ne s'enlève plus : on l'essaie d'abord sur un compartiment jetable.

1. Créez `timbak-sauvegardes-essai` (Paris), avec **versions activées**.
2. Activez le verrouillage d'objets (Object Lock) dans la console.
3. Rétention par défaut (la console ne sait pas encore le faire : outil compatible S3, par exemple `aws` en ligne de commande réglé sur `https://s3.fr-par.scw.cloud`) :
   ```sh
   aws s3api put-object-lock-configuration --bucket timbak-sauvegardes-essai \
     --object-lock-configuration '{"ObjectLockEnabled":"Enabled","Rule":{"DefaultRetention":{"Mode":"COMPLIANCE","Days":1}}}'
   ```
   (1 jour pour l'essai ; 30 jours pour le vrai compartiment.)
4. Cycle de vie : les versions courantes expirent après **30 jours** (1 jour pour l'essai), les anciennes versions **1 jour** après être devenues anciennes, et les « marqueurs de suppression » orphelins sont nettoyés (règle « expired object delete markers »), sinon ils s'accumulent.
5. Envoyez un fichier, puis essayez de le supprimer et de l'écraser : la suppression doit seulement créer un « marqueur » et l'ancienne version doit rester lisible et non supprimable pendant la rétention.
6. Revenez 2 à 3 jours plus tard : le fichier a-t-il disparu ? **[à vérifier]** Notez la durée réelle de vie d'une sauvegarde dans ADR-047 (attendu : 30 à 31 jours pour le vrai compartiment).

Ensuite seulement, créez le vrai compartiment `timbak-sauvegardes` avec les mêmes réglages (rétention 30 jours, cycle de vie 30 jours / 1 jour).

### 1.3 Deux accès (IAM), chacun limité à ce compartiment

| Application IAM | Droits | Utilisée par |
|---|---|---|
| `timbak-sauvegarde-ecriture` | `ObjectStorageObjectsWrite` | le serveur (envoi chaque nuit) |
| `timbak-controle-lecture` | `ObjectStorageObjectsRead` + `ObjectStorageBucketsRead` | la machine de contrôle |

Le serveur peut **écrire** mais ni lire ni lister ; la machine de contrôle peut **lire** mais pas écrire. Créez une clé d'API pour chacune et rangez-les dans votre gestionnaire de mots de passe.

---

## 2. Les clés de chiffrement (sur votre ordinateur)

Chaque sauvegarde est chiffrée avec `age` pour **deux** clés : la vôtre (restauration en cas de sinistre) et la clé de test (restauration mensuelle de contrôle).

```sh
age-keygen -o cle-nicolas.txt   # affiche « Public key: age1… »
age-keygen -o cle-test.txt      # affiche « Public key: age1… »
```

- `cle-nicolas.txt` (privée) : jamais sur un serveur. Gardez-la dans votre gestionnaire de mots de passe **et** une copie de secours hors ligne (clé USB rangée à part). Sans elle, une sauvegarde ne peut pas être relue par vous.
- `cle-test.txt` (privée) : seulement sur la machine de contrôle (étape 5).
- Les deux lignes `age1…` (publiques) vont dans `BACKUP_RECIPIENTS` sur le serveur, la vôtre d'abord, séparées par une virgule.

---

## 3. DNS (`timbak.app`)

| Nom | Type | Vers |
|---|---|---|
| `api.timbak.app` | A (et AAAA si IPv6) | adresse publique de `timbak-prod` |
| `inbound.timbak.app` | MX | les deux serveurs de réception indiqués par Brevo (`inbound1…`, `inbound2…`) |
| `timbak.app` | TXT / CNAME | enregistrements d'expéditeur donnés par Brevo (SPF, DKIM, DMARC) pour `no-reply@timbak.app` |
| `dl.timbak.app` | CNAME | adresse **Edge Services** placée devant le compartiment `timbak-telechargements` (HTTPS obligatoire sur `.app`, voir `docs/pilotes-construction.md` § 3) |

---

## 4. Le serveur (Coolify)

1. Installez Coolify sur `timbak-prod` et réglez le **fuseau du serveur sur `Europe/Paris`** (les tâches planifiées suivent ce fuseau).
2. Proxy : recopiez le réglage de `deploy/traefik-proxy.md` (aucun journal d'accès : il garderait les jetons des liens publics).
3. Nouvelle ressource **Docker Compose** depuis le dépôt GitHub : **Base Directory = `/deploy`**, **Docker Compose Location = `/compose.prod.yml`** (Coolify lance compose depuis le Base Directory ; avec `/`, le chemin `..` des images sortirait du dépôt et le déploiement échouerait). Domaine `https://api.timbak.app` sur le service `api` (port 3000).
4. Variables (onglet « Environment Variables », toutes marquées secrètes sauf les adresses publiques). Pour **chaque** variable, **décochez « Build Variable »** (disponible à la construction) : aucune n'est utile à la construction, et cochée elle resterait lisible dans l'historique de l'image. Coolify donne toutes les variables à tous les services : `compose.prod.yml` vide les accès d'exploitation pour l'API et le worker, qui refusent de démarrer s'ils les reçoivent quand même.

| Variable | Valeur |
|---|---|
| `POSTGRES_ADMIN_PASSWORD` | `openssl rand -hex 20` (lettres et chiffres seulement : un `@`, `/` ou `#` casserait l'adresse ci-dessous) |
| `ADMIN_DATABASE_URL` | `postgres://postgres:<POSTGRES_ADMIN_PASSWORD>@postgres:5432/timbak` (l'utilisateur doit s'appeler **`postgres`** : la restauration de contrôle recrée la base sous ce nom) |
| `APP_DATABASE_URL` | `postgres://timbak_app:<mot de passe de l'étape 4.6>@postgres:5432/timbak` |
| `REDIS_URL` | `redis://redis:6379` |
| `AUTH_SECRET` | 64 caractères aléatoires |
| `APP_ORIGINS` | `tauri://localhost,http://tauri.localhost,capacitor://localhost,https://localhost` (Desktop Mac, Desktop Windows, iPhone, Android ; ADR-049, à confirmer au premier lancement de chaque application) |
| `REVIEW_DEMO_EMAIL`, `REVIEW_DEMO_CODE`, `REVIEW_DEMO_UNTIL` | **vides** (normal). Seulement pendant la relecture d'Apple : adresse du compte de démonstration, son code fixe de 6 chiffres et son dernier jour valable (`AAAA-MM-JJ`, heure de Paris, 30 jours au plus : l'API refuse de démarrer au-delà). Passé ce jour, le code fixe ne marche plus tout seul ; vider quand même les trois variables dès la relecture passée, puis redéployer (`docs/pilotes-construction.md`) |
| `BREVO_API_KEY`, `EMAIL_FROM` | clé Brevo, `no-reply@timbak.app` (adresse validée en production le 17/12) |
| `FEEDBACK_TO_EMAIL` | adresse qui reçoit les retours des pilotes (« Faire un retour »), par exemple votre adresse. Vide = le bouton répond « pas encore ouvert ». Une adresse mal écrite fait pareil, avec un avertissement dans le journal de l'API |
| `BLOCKED_EMAILS` | **vide** (normal). Emails dont l'accès est suspendu, séparés par des virgules (majuscules et espaces ignorés) : connexion, inscription et toute requête refusées avec « Accès suspendu » (403), même avec une session déjà ouverte. Retirer l'email puis redéployer rend l'accès, rien n'est effacé. Le journal de l'API indique seulement le nombre d'accès suspendus (et le nombre d'entrées illisibles). Limites : les salariés sans email d'un dirigeant suspendu gardent leur accès ; les liens publics (dépôt de pièces, demande, agenda) continuent (ADR-052) |
| `ADMIN_NOTIFY_EMAIL` | adresse prévenue par email (Brevo) à chaque nouveau compte dirigeant : entreprise, nom, email, date. Vide = aucune alerte. Une panne de cet envoi n'empêche jamais l'inscription (erreur écrite au journal seulement) ; une adresse mal écrite désactive l'alerte avec un avertissement |
| `SIRENE_API_KEY`, `MISTRAL_API_KEY`, `MISTRAL_MODEL`, `MISTRAL_OCR_MODEL`, `GLADIA_API_KEY` | voir `docs/ops-fournisseurs-ia.md` |
| `SUPERPDP_MODE` (`off` tant que non activé), `SUPERPDP_CLIENT_ID`, `SUPERPDP_CLIENT_SECRET`, `SUPERPDP_REDIRECT_URI`, `SUPERPDP_TOKEN_KEY`, `SUPERPDP_DAILY_ACTIVATIONS` | voir ADR-032 |
| `DEPOT_PUBLIC_URL`, `DEPOT_LINK_SECRET`, `DEPOT_LINK_KEY_VERSION` | `https://api.timbak.app`, 64 caractères, `1` |
| `REQUEST_PUBLIC_URL`, `REQUEST_LINK_SECRET` | `https://api.timbak.app`, 64 caractères |
| `INBOUND_DOMAIN`, `INBOUND_ADDRESS_KEY`, `BREVO_INBOUND_TOKEN` | `inbound.timbak.app`, 32 octets en base64 (44 caractères, `openssl rand -base64 32`), 64 caractères |
| `CALENDAR_URL_KEY`, `AGENDA_FEED_SECRET`, `AGENDA_PUBLIC_URL` | 64 caractères, 64 caractères, `https://api.timbak.app` |
| `BACKUP_RECIPIENTS` | `age1…(vous),age1…(test)` |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET` | `https://s3.fr-par.scw.cloud`, `fr-par`, `timbak-sauvegardes` |
| `S3_ACCESS_KEY`, `S3_SECRET_KEY` | clé de `timbak-sauvegarde-ecriture` |
| `OPS_EMAIL` | votre adresse (alertes de sauvegarde) |

Chaque clé « 64 caractères » est différente des autres (`openssl rand -hex 32`), y compris le mot de passe de `timbak_app` (`openssl rand -hex 20`). Ne mettez **jamais** `EMAIL_MODE`, `SIRENE_MODE`, `MISTRAL_MODE`, `GLADIA_MODE` ni `CALENDAR_MODE` : vides, ce sont les vrais fournisseurs ; l'API refuse de démarrer avec un mode de test en production.

5. Premier déploiement : le service `migrate` crée tables, rôles et règles de séparation, puis s'arrête (normal) ; `api` et `worker` attendent qu'il ait réussi. Cet ordre compte à chaque mise à jour : par exemple, l'API de la PR 1c lit le fuseau du salarié par la migration `0033` (ADR-049).
6. Mot de passe de l'application (une fois, terminal du service `postgres` dans Coolify, `psql -U postgres -d timbak`) :
   ```
   ALTER ROLE timbak_app LOGIN;
   \password timbak_app
   ```
   (`\password` demande la valeur sans l'écrire dans l'historique ni dans les journaux.) Mettez la même valeur dans `APP_DATABASE_URL`, puis redéployez. L'API et le worker utilisent **tous les deux** `timbak_app` (voir `docs/ops-roles-postgres.md`).
7. Tâche planifiée Coolify : service **`ops`**, commande `timbak-ops backup`, tous les jours à **03:30** (`30 3 * * *`), **délai (timeout) 14400 s** : le délai par défaut (300 s) tuerait la sauvegarde dès que la base pèse quelques Go, sans email d'échec (seule l'alerte des 26 h le verrait le lendemain).
8. Lancez une première sauvegarde à la main (même commande, terminal du service `ops`) et vérifiez qu'elle sort sans erreur.

---

## 5. La machine de contrôle (`timbak-controle`)

Elle est **aussi sensible que la production** : avec la clé de test, elle peut lire toutes les sauvegardes. Accès SSH par clé seulement, aucun autre port ouvert.

1. Installez Docker.
2. Sur GitHub, ajoutez une **clé de déploiement en lecture seule** au dépôt (Settings > Deploy keys, case « write » décochée) ; clonez le dépôt avec elle dans `/opt/timbak`.
3. Clé de test, lisible seulement par l'utilisateur `postgres` du conteneur (numéro 999) :
   ```sh
   sudo mkdir -p /etc/timbak && sudo cp cle-test.txt /etc/timbak/cle-test.txt
   sudo chown 999:999 /etc/timbak/cle-test.txt && sudo chmod 600 /etc/timbak/cle-test.txt
   ```
4. Fichier `/etc/timbak/controle.env` (droits 600, **hors du dépôt** : un fichier de réglages dans le dossier du dépôt finirait dans l'image construite) :
   ```
   S3_ENDPOINT=https://s3.fr-par.scw.cloud
   S3_REGION=fr-par
   S3_BUCKET=timbak-sauvegardes
   S3_ACCESS_KEY=<clé de timbak-controle-lecture>
   S3_SECRET_KEY=<secret de timbak-controle-lecture>
   BREVO_API_KEY=<clé Brevo>
   EMAIL_FROM=no-reply@timbak.app
   OPS_EMAIL=<votre adresse>
   RESTORE_IDENTITY_HOST_PATH=/etc/timbak/cle-test.txt
   ```
   Jamais `ADMIN_DATABASE_URL` ici (la commande refuse de tourner). Effacez ensuite la copie de `cle-test.txt` déposée sur la machine pour l'installer (`shred -u ~/cle-test.txt`).
5. Construisez l'image sur place : `cd /opt/timbak/deploy && docker compose --env-file /etc/timbak/controle.env -f compose.controle.yml build`.
6. Heure de Paris pour la machine (cron suit l'heure du système) : `sudo timedatectl set-timezone Europe/Paris && sudo systemctl restart cron`, puis `crontab -e` :
   ```
   0 9 * * *  cd /opt/timbak/deploy && docker compose --env-file /etc/timbak/controle.env -f compose.controle.yml run --rm -T ops watch >> /var/log/timbak-controle.log 2>&1
   0 5 1 * *  cd /opt/timbak/deploy && docker compose --env-file /etc/timbak/controle.env -f compose.controle.yml run --rm -T ops restore-check >> /var/log/timbak-controle.log 2>&1
   ```
   (créez d'abord `/var/log/timbak-controle.log` appartenant à votre utilisateur). Le journal garde la trace d'un échec de Docker lui-même (image effacée, disque plein), qui n'enverrait aucun email. Après chaque mise à jour du dépôt : `git pull` puis l'étape 5.
7. Si votre compte Brevo limite les clés d'API par adresse IP, ajoutez l'adresse de cette machine.

Ce que vous recevez : rien les jours normaux ; « Sauvegardes Timbak : tout va bien » **chaque lundi** (s'il manque, la machine de contrôle est arrêtée) ; une alerte si aucune sauvegarde complète depuis plus de 26 h ou si le stockage est illisible ; « Restauration Timbak : OK » (ou « échec ») le 1er du mois, avec les comptes et la taille de la base : **si aucun email de restauration n'est arrivé le 1er au matin, regardez `/var/log/timbak-controle.log`** (rien d'autre ne le signale). Au-delà de 5 Go, l'email le dit : c'est le moment de passer les fichiers au stockage S3 (arbitrage A).

---

## 6. Vérifications réelles (une fois en service)

1. **Jetons jamais gardés** : appelez `https://api.timbak.app/agenda/<jeton>.ics` (un vrai lien de flux), puis cherchez le jeton :
   - `docker logs coolify-proxy 2>&1 | grep <jeton>` → rien ;
   - `sudo grep -r <jeton> /data/coolify/proxy/` → rien (Coolify peut y écrire un journal d'accès) ;
   - journaux de l'API dans Coolify → rien.
2. **Accès d'exploitation absents de l'API et du worker** : `docker exec <conteneur api> env | grep -E 'ADMIN_DATABASE_URL|POSTGRES_ADMIN_PASSWORD|S3_|BACKUP_RECIPIENTS'` (puis le même pour le worker) → seulement des valeurs vides. Et `docker history --no-trunc <image>` des images construites par Coolify → aucune valeur secrète.
3. **Redis** : terminal du service `redis`, `redis-cli CONFIG GET maxmemory-policy` → `noeviction`.
4. **Sauvegarde** : un fichier `daily/<date>/….dump.age` et son `….manifest.age` dans le compartiment le lendemain matin.
5. **Contrôle** : `docker compose --env-file /etc/timbak/controle.env -f compose.controle.yml run --rm ops watch` à la main sur la machine de contrôle → sortie 0 ; le premier lundi, l'email « tout va bien ».
6. **Restauration** : `… run --rm ops restore-check` à la main → email « Restauration Timbak : OK ».
7. **Ce que le verrouillage permet vraiment** **[à vérifier]** : depuis le serveur, essayer de supprimer une sauvegarde avec la clé d'écriture doit échouer (ou ne laisser qu'un marqueur, l'ancienne version restant lisible).
