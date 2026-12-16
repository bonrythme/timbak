# Fournisseurs de l'assistant : réglages à faire à la main (ADR-015, ADR-023)

Ces réglages ne peuvent pas être faits par le code. À cocher **avant la mise en ligne** (T4.3) et à revérifier une fois par an.
Faits vérifiés sur la documentation officielle le 13/12/2026 ; la revérifier avant toute modification.

## Mistral AI
- [ ] Formule payante (la formule gratuite autorise l'entraînement sur nos données).
- [ ] Admin › Privacy : **désactiver « Anonymous improvement data »** (entraînement sur nos données).
- [ ] Facultatif, recommandé : demander la **rétention zéro** au support (motif : données d'entreprises clientes). Elle ne couvre que les appels sans état (c'est notre cas).
- [ ] Clé dans `MISTRAL_API_KEY` et modèle dans `MISTRAL_MODEL` (fichier `.env` du serveur). Le modèle doit avoir un tarif dans `packages/shared/src/ai/prices.ts` ; le serveur vérifie au démarrage qu'il est servi par `https://api.eu.mistral.ai`.
- [ ] Import de factures (ADR-024) : `MISTRAL_OCR_MODEL=mistral-ocr-4-1`. Au démarrage, si ce modèle n'est pas servi par l'adresse européenne, le journal l'indique et le bouton d'import reste caché (les 3 questions marchent toujours). Disponibilité en Europe non confirmée au 13/12/2026 : à vérifier au premier démarrage. Les PDF sont envoyés en ligne (jamais via l'API Files) et ne sont jamais conservés par Timbak.
- [ ] Dossiers administratifs (ADR-042) : vérifier que `MISTRAL_MODEL` **lit les photos avec la réponse imposée** sur `https://api.eu.mistral.ai` (premier essai réel d'une pièce photo). Non confirmé par la documentation au 15/12/2026. En cas de refus, l'avis photo reste « À vérifier par vous » : choisir un modèle qui lit les images et ajouter son tarif.
- À savoir : l'adresse européenne coûte 10 % de plus (déjà compté) ; la gestion du compte (clés, facturation) peut être traitée hors UE, aucune donnée métier n'y passe (à noter au registre RGPD).

## Gladia
- [ ] Créer le compte **sur eu.app.gladia.io** (région Europe : compte et clés sont propres à la région).
- [ ] Settings › Data retention : **désactiver l'entraînement** (activé par défaut sur Free et Self-serve).
- [ ] Clé dans `GLADIA_API_KEY`.
- À savoir : le serveur supprime chaque transcription chez Gladia dès qu'elle est lue (`DELETE`) ; sans cela, audio et texte sont gardés 3 semaines.

## Brevo
- [ ] **Suivi des clics désactivé** pour les emails transactionnels. Le lien de dépôt des dossiers administratifs porte son code après `#` (ADR-042) : si Brevo réécrit les liens pour compter les clics, cette partie peut être perdue et le client arrive sur « Ce lien n'est plus valable ». Vérifié le 15/12/2026 : l'API d'envoi transactionnel n'offre **aucun paramètre** pour couper le suivi des clics (seul `contactPixelTrackingConsent` règle le pixel d'ouverture) ; d'après le forum Brevo (2024), la coupure se demande au support (offre Entreprise). Sources : https://community.brevo.com/t/no-way-to-disable-by-option-tracking-in-transactional-e-mail/201 et https://developers.brevo.com/changelog/2026/7/21.md . À revérifier avant la mise en ligne.
- [ ] **Tester un vrai email** de lien de dépôt (adresse de test) : ouvrir le lien depuis la boîte de réception sur téléphone et ordinateur, la page doit montrer le dossier. Si le `#` est perdu et que le suivi ne peut pas être coupé : prévenir Nicolas avant toute mise en ligne (repli possible : « Copier le lien » par SMS, qui ne passe pas par Brevo).
- [ ] **Réception des emails transférés** (T4.1, ADR-045, doc Brevo « Inbound parsing » relue le 16/12/2026) : créer un sous-domaine dédié (ex. `demandes.timbak.fr`), y poser les 2 enregistrements MX `inbound1.sendinblue.com` et `inbound2.sendinblue.com` (priorité 10 selon la doc lue ; la relecture Fable a vu 10/20 ailleurs : reprendre la valeur exacte de la doc Brevo du jour au moment de poser les MX), puis créer le webhook de type `inbound` (événement `inboundEmailProcessed`) vers `https://<api>/webhooks/brevo/inbound`. Variables : `INBOUND_DOMAIN` (ce sous-domaine), `INBOUND_ADDRESS_KEY` (32 octets aléatoires en base64), `BREVO_INBOUND_TOKEN` (≥ 32 octets aléatoires) — les trois ensemble, clés distinctes des autres.
- [ ] **Authentification du webhook entrant** : la page « Secured webhooks » de Brevo (jeton porteur, identifiants dans l'adresse, en-têtes) ne dit pas clairement si elle vaut pour la réception. Au premier essai réel : régler le jeton porteur ; s'il n'arrive pas, mettre les identifiants dans l'adresse (`https://brevo:<jeton>@<api>/webhooks/brevo/inbound`, accepté aussi). Vérifier qu'un appel sans jeton reçoit 401 et qu'un vrai transfert crée une demande « Email transféré ».
- [ ] **Forfait Brevo** : la réception d'emails n'indique pas de forfait requis dans la doc ; à confirmer avec Brevo avant la mise en ligne.
- [ ] **Essai réel du lien de demande** (`/demande#jeton`) partagé par WhatsApp, réseaux sociaux et QR code avant impression (check-list de Nicolas, 16/12) : le `#` doit arriver intact.

## Planning (ADR-044)
- [ ] `CALENDAR_URL_KEY` : 32 octets aléatoires en base64 (chiffre les adresses d'agenda). Ne jamais la changer sans ré-ajouter les agendas (lecture impossible : code « CLE »).
- [ ] `AGENDA_FEED_SECRET` : au moins 32 caractères aléatoires, **différent** de la clé ci-dessus. Le changer coupe tous les liens publiés.
- [ ] `AGENDA_PUBLIC_URL` : adresse `https` publique de l'API (sinon celle de la page de dépôt). Sans elle, le lien « Mon planning dans mon agenda » est indiqué « Pas encore disponible ».
- [ ] Proxy / hébergeur (Coolify) : **ne pas journaliser le chemin** des requêtes `/agenda/` (le jeton du lien y est), comme `/depot`.
- [ ] Pare-feu du serveur : sortie `https` vers `calendar.google.com`, `outlook.office365.com`, `outlook.live.com` (lecture des agendas).
- À savoir : Google et Outlook relisent un agenda abonné à leur rythme (plusieurs heures possibles) ; les missions récentes peuvent tarder à y paraître. À dire au dirigeant dans l'aide.

## Lien de demande (ADR-045)
- [ ] `REQUEST_LINK_SECRET` : au moins 32 caractères aléatoires, **différent** de toutes les autres clés (`DEPOT_LINK_SECRET`, `AGENDA_FEED_SECRET`, `AUTH_SECRET`…). Le changer coupe tous les liens de demande (chaque dirigeant fait [Nouveau lien]).
- [ ] `REQUEST_PUBLIC_URL` (sinon `DEPOT_PUBLIC_URL`) en `https`, et `TRUST_PROXY` réglé (sinon le serveur refuse de démarrer : les limites par adresse s'appliqueraient au proxy).
- [ ] Proxy / hébergeur : ne pas journaliser l'en-tête `X-Demande-Token`.
- [ ] **Avant toute impression** (carte de visite, camion, flyer) : essayer le lien `/demande#<jeton>` partagé par **WhatsApp**, par **réseaux sociaux** (Facebook, Instagram) et par **QR code** lu avec l'appareil photo d'un iPhone et d'un Android. La page doit montrer le formulaire au nom de l'entreprise. Si l'un d'eux perd la partie après `#` : prévenir Nicolas avant impression (exigence du 16/12).

## Changement de prix
Ajouter une **nouvelle version** dans `packages/shared/src/ai/prices.ts` (jamais modifier une version existante), avec la source et la date, puis la passer en `CURRENT_PRICE_VERSION`.
