# Construire les installateurs des pilotes

Pour Nicolas. Ce document dit ce qu'il faut créer **une fois** (clés, réglages GitHub, compartiment de téléchargement, compte Apple), puis comment lancer une construction. Décision : ADR-049.

Rien ne se construit tout seul : la construction se lance **à la main** dans GitHub, et l'action ne peut rien écrire dans le dépôt.

---

## 1. Réglages GitHub (une fois)

Dans le dépôt `bonrythme/timbak` : **Settings > Secrets and variables > Actions**.

### Variables (onglet « Variables »)

| Nom | Valeur | Pourquoi |
| :--- | :--- | :--- |
| `TIMBAK_API_URL` | `https://api.timbak.app` | Adresse de l'API inscrite dans les 4 applications, **sans barre oblique finale**. La construction s'arrête si elle ne commence pas par `https://`. |
| `APPLE_TEAM_ID` | l'identifiant d'équipe Apple (10 caractères, visible dans developer.apple.com > Membership) | Seulement pour l'iPhone. |

### Secrets (onglet « Secrets »)

| Nom | Contenu |
| :--- | :--- |
| `ANDROID_KEYSTORE_BASE64` | la clé Android, encodée (voir § 2) |
| `ANDROID_KEYSTORE_PASSWORD` | mot de passe du fichier de clé |
| `ANDROID_KEY_ALIAS` | `timbak` (le nom choisi au § 2) |
| `ANDROID_KEY_PASSWORD` | mot de passe de la clé (souvent le même) |
| `ASC_KEY_ID` | identifiant de la clé App Store Connect (§ 4) |
| `ASC_ISSUER_ID` | identifiant « Issuer » affiché au-dessus de la liste des clés (§ 4) |
| `ASC_KEY_P8_BASE64` | le fichier `.p8` téléchargé, encodé (§ 4) |

Les secrets ne sont donnés qu'à l'étape de signature, décodés dans un dossier temporaire de la machine GitHub et effacés à la fin. Ils n'apparaissent jamais dans les journaux.

---

## 2. Clé de signature Android (une fois, à garder précieusement)

Un `.apk` doit être signé pour s'installer, et **chaque mise à jour doit être signée avec la même clé**. Sans elle, les pilotes devront désinstaller l'application (et perdre ce qui attendait d'être envoyé) pour installer la suivante.

Sur ton ordinateur (Java installé) :

```bash
keytool -genkeypair -v -keystore timbak-pilotes.jks -alias timbak \
  -keyalg RSA -keysize 4096 -validity 10000 \
  -dname "CN=Timbak, O=Timbak, C=FR"
```

`keytool` demande deux mots de passe (fichier et clé). Puis :

```bash
base64 -w0 timbak-pilotes.jks > timbak-pilotes.b64     # sur Mac : base64 -i timbak-pilotes.jks -o timbak-pilotes.b64
```

- Colle le contenu de `timbak-pilotes.b64` dans le secret `ANDROID_KEYSTORE_BASE64`, et les mots de passe dans les deux autres secrets.
- Range `timbak-pilotes.jks` et ses mots de passe dans ton coffre, **hors du dépôt** (le dépôt refuse déjà les fichiers `*.jks`, `*.keystore`, `*.p8`, `*.p12`, `*.mobileprovision`).
- Efface `timbak-pilotes.b64`.

---

## 3. Page de téléchargement `dl.timbak.app` (une fois)

Ta décision : un compartiment Scaleway **public en mode site web**, qui ne contient **que** la page et les installateurs (aucune donnée). Rien ne tourne sur l'API.

**Attention : tout domaine en `.app` s'ouvre obligatoirement en `https://`** (règle imposée par les navigateurs, sans bouton pour passer outre). Le mode « site web » d'un compartiment ne fournit pas de certificat pour `dl.timbak.app` : il faut placer **Edge Services** de Scaleway devant le compartiment. Edge Services a son propre tarif (à regarder sur la page de prix Scaleway avant d'activer) ; le certificat Let's Encrypt géré par Scaleway est gratuit et se renouvelle seul.

1. Console Scaleway > Object Storage > **Create bucket** : nom `timbak-telechargements`, région **Paris** (`fr-par`), visibilité **publique**.
2. Onglet **Bucket website** : activer, document d'index `index.html`.
3. Onglet **Edge Services** du compartiment : activer, puis **domaine personnalisé** `dl.timbak.app`.
4. DNS : `dl.timbak.app` en **CNAME** vers l'adresse Edge Services affichée par Scaleway (ligne prévue dans `docs/ops-deploiement.md`). Une fois le CNAME en place, choisir le certificat **Let's Encrypt** géré (l'option n'apparaît qu'avec un CNAME correct).
5. Déposer `deploy/dl/index.html` (après avoir rempli les tailles et la date) et les fichiers construits, **avec ces noms** :
   - `Timbak-Windows.msi`
   - `Timbak-Mac.dmg`
   - `Timbak-Android.apk`
6. Vérifier dans un navigateur : `https://dl.timbak.app` s'ouvre **sans avertissement de sécurité**, la page s'affiche, les 3 liens téléchargent.

Si tu préfères ne pas activer Edge Services, le repli est de donner aux pilotes l'adresse `https://…` propre au compartiment (affichée dans l'onglet « Bucket website ») au lieu de `dl.timbak.app`.

La page dit aux moteurs de recherche de ne pas l'indexer (`noindex`). Si tu préfères que l'action dépose elle-même les fichiers plus tard, il faudra une clé Scaleway limitée à ce seul compartiment : on en reparlera, ce n'est pas fait.

---

## 4. Compte Apple et TestFlight (avant le premier envoi iPhone)

Tant que ce n'est pas fait, laisse la case « iPhone » décochée : la construction iPhone s'arrête avec un message clair si les accès manquent, sans gêner les 3 autres.

1. **Compte Apple Developer** (individuel, 99 $ par an) : developer.apple.com > Account > Enroll.
2. **Identifiant de l'application** : developer.apple.com > Certificates, Identifiers & Profiles > Identifiers > **+** > App IDs > App : description « Timbak », Bundle ID **explicite** `fr.timbak.mobile`. Aucune « capability » à cocher.
3. **Fiche App Store Connect** : appstoreconnect.apple.com > Apps > **+** > New App : plateforme iOS, nom « Timbak », langue principale Français, Bundle ID `fr.timbak.mobile`, SKU `timbak-mobile`.
4. **Clé d'accès d'équipe** : App Store Connect > Users and Access > Integrations > **App Store Connect API** > Team Keys > **+** : nom « GitHub pilotes », accès **App Manager**. Télécharge le fichier `AuthKey_XXXXXXXXXX.p8` (téléchargeable **une seule fois**).
   - `ASC_KEY_ID` = la colonne « Key ID » ;
   - `ASC_ISSUER_ID` = « Issuer ID » au-dessus de la liste ;
   - `ASC_KEY_P8_BASE64` = `base64 -i AuthKey_XXXXXXXXXX.p8` (Mac) ;
   - range le `.p8` dans ton coffre, puis efface la copie.
   La clé doit être une clé **d'équipe** (pas une clé individuelle) : c'est elle qui permet à la machine GitHub de créer seule le certificat et le profil de signature.
5. **Testeurs** : App Store Connect > Timbak > TestFlight. Testeurs internes (jusqu'à 100 personnes ayant un accès à ton compte) : aucune relecture d'Apple. **Testeurs externes** (les pilotes) : créer un groupe « Pilotes », y ajouter leurs emails ; la première version passe une **relecture d'Apple** (en général 1 à 2 jours).
6. **Compte de démonstration pour la relecture d'Apple** (ta décision, question 8) :
   - créer sur l'API de production une entreprise fictive (par exemple « Démo Timbak », adresse email à toi, par exemple `demo-apple@timbak.app`) et un salarié de démonstration ;
   - dans Coolify, service `api` : `REVIEW_DEMO_EMAIL` = cette adresse, `REVIEW_DEMO_CODE` = 6 chiffres (ni tous identiques, ni qui se suivent), `REVIEW_DEMO_UNTIL` = dernier jour où le code fixe doit marcher (`AAAA-MM-JJ`, heure de Paris, **30 jours au plus** : par exemple 15 jours après l'envoi à la relecture), puis redéployer ; le journal de l'API affiche un avertissement avec la date de fin ;
   - dans TestFlight > Test Information > « Sign-in required » : l'email et le code, avec la phrase « Saisissez cette adresse, puis ce code à 6 chiffres. » ;
   - **dès la relecture passée** : vider les trois variables et redéployer. Même en cas d'oubli, le code fixe cesse de marcher tout seul le lendemain de la date de fin (un code au hasard part alors par email, comme pour tout le monde). Si Apple relit plus tard que prévu, repousser la date et redéployer.
   Seule cette adresse reçoit le code fixe ; toutes les autres reçoivent un code au hasard par email comme d'habitude (mêmes 10 minutes, mêmes 5 essais, mêmes limites).

**Si la signature automatique échoue** (message « No profiles for 'fr.timbak.mobile' were found » ou « Cloud signing permission error ») : vérifier que la clé est bien une clé d'équipe avec l'accès App Manager. Si cela ne suffit pas, le repli est une signature manuelle (certificat de distribution `.p12` et profil `.mobileprovision` rangés en secrets) : demande-moi, c'est un petit changement de l'action.

---

## 5. Lancer une construction

1. GitHub > onglet **Actions** > « Installateurs pilotes » > **Run workflow**.
2. Choisir la branche `main`, écrire la version (trois nombres, par exemple `0.1.0` ; augmenter à chaque nouvelle distribution), cocher les systèmes voulus et **décocher les autres** (Mac et Android sont cochés par défaut : les décocher tant que leurs accès ne sont pas prêts).
3. Attendre (environ 15 à 30 minutes ; le Mac est le plus long).
4. En bas de la page de l'exécution, rubrique **Artifacts** : `timbak-windows-0.1.0`, `timbak-mac-0.1.0`, `timbak-android-0.1.0` (fichiers zip à ouvrir). L'iPhone n'a pas de fichier : la version apparaît dans TestFlight après le traitement d'Apple (10 à 30 minutes de plus).
5. Renommer les fichiers comme au § 3 et les déposer dans le compartiment.

Le numéro de construction (Android et iPhone) est le numéro de l'exécution GitHub : il augmente tout seul, ce qu'exigent Android et Apple pour accepter une mise à jour.

**Première construction : c'est toi qui la lances.** Les constructions n'ont pas pu être essayées dans l'environnement où le code a été écrit (pas de Windows, de Mac ni d'outils Android). Si une étape échoue, envoie-moi le message d'erreur de l'étape en rouge.

---

## 6. Ce qui reste à cocher avant le premier pilote

Voir `docs/pilotes-checklist.md` (essais sur de vrais appareils) et `docs/pilotes-installation.md` (écrans d'avertissement à capturer sur une vraie machine).
