# Check-list d'essais réels avant le premier pilote

À cocher à la main, sur de **vrais appareils**, avec les installateurs construits par l'action « Installateurs pilotes » (`docs/pilotes-construction.md`) et l'API de production (ADR-047). Ce qui ne pouvait pas être essayé dans l'environnement de développement (pas de Windows, de Mac, d'Android, d'iPhone ni de moteur Safari) est ici. Décisions : ADR-049 (applications), ADR-047 (serveur), ADR-045 (demandes), ADR-015 (fournisseurs).

Noter pour chaque ligne : date, appareil et version du système, résultat. Toute ligne qui échoue = me l'envoyer avant d'inviter un pilote.

## 1. Installation et premier lancement

- [ ] Windows : installation avec les écrans de `docs/pilotes-installation.md` ; captures faites.
- [ ] Mac Apple (M1 ou plus récent) : « Ouvrir quand même » est proposé (et **pas** « endommagé ») ; captures faites.
- [ ] Mac Intel, si un pilote en a un : même essai.
- [ ] Android : installation depuis le navigateur, puis **mise à jour** par-dessus avec une version plus récente (même clé : rien de perdu).
- [ ] iPhone : invitation TestFlight reçue, installation.
- [ ] Premier lancement sur les 4 : connexion par code reçu par email. Si l'application dit « impossible de joindre le serveur », c'est la liste des origines autorisées (`APP_ORIGINS`) : relever l'adresse exacte de l'application et me l'envoyer.

## 2. Politique de sécurité de l'application Desktop (Windows et Mac)

- [ ] Aucune page blanche ; la police Inter s'affiche.
- [ ] Rendu des PDF (devis, facture) dans l'application.
- [ ] Facture reçue : le document s'affiche dans son cadre.
- [ ] Lecteur vocal sur une fiche chantier : l'onde s'affiche (pas une simple barre) et le son joue.
- [ ] Liens qui ouvrent une nouvelle fenêtre (`window.open`, par exemple « Voir le PDF ») : quelque chose s'ouvre.
- [ ] Sur Mac, ces mêmes points (moteur Safari, différent de celui des tests automatiques).

## 3. Téléchargements dans l'application Desktop

- [ ] PDF téléchargé sur Windows : le fichier est dans Téléchargements et s'ouvre.
- [ ] PDF téléchargé sur Mac : idem. **Si rien ne se passe sur Mac**, me prévenir : petit gestionnaire de téléchargement à ajouter dans la coquille (ta décision, question 7 ; je demande avant tout module en plus).
- [ ] Export « Pour mon comptable » d'environ **300 Mo** sur Windows et sur Mac : fichier complet, s'ouvre, mémoire de l'ordinateur raisonnable pendant l'export.

## 4. Micro et appareil photo

- [ ] Mac : dictée d'un devis ; la demande d'accès au micro s'affiche en français.
- [ ] Windows : dictée d'un devis.
- [ ] Android : photo (l'appareil photo s'ouvre, pas le sélecteur de fichiers) et vocal.
- [ ] Android : refuser le micro une fois, puis réessayer : message clair, rien de bloqué.
- [ ] iPhone : photo et vocal (moteur Safari) ; textes des demandes d'accès en français.
- [ ] Vocal coupé par le verrouillage de l'écran (Android et iPhone) : ce qui a été enregistré est gardé ou un message le dit.

## 5. Hors ligne et jeton du téléphone

- [ ] Mode avion : prendre une photo et un vocal, couper l'application, la rouvrir, remettre le réseau : les deux partent, sans doublon.
- [ ] Salarié qui **tue** l'application puis la rouvre : toujours connecté (jeton gardé par le téléphone).
- [ ] Laisser un envoi en attente plus de 24 h (mode avion) : la ligne ambre « Des envois attendent depuis plus d'un jour… » apparaît dans la mission ouverte.
- [ ] iPhone **presque plein** : les envois en attente ne disparaissent pas (stockage protégé demandé).
- [ ] Déconnexion : en rouvrant l'application, il faut se reconnecter.

## 6. Heures au fuseau de l'entreprise

- [ ] Entreprise réunionnaise, ordinateur ou téléphone réglé à l'heure de Paris : l'heure d'un envoi du salarié et l'heure d'une demande reçue sont à l'heure de La Réunion, côté dirigeant **et** côté salarié.
- [ ] Mode Terrain : « aujourd'hui » suit l'heure de l'entreprise.

## 7. Liens et fournisseurs

- [ ] Lien de demande `#jeton` ouvert depuis WhatsApp, un SMS et un QR code imprimé : la page de demande s'affiche entière.
- [ ] Vérifications d'ADR-015 : Mistral et Gladia en UE avec entraînement coupé, Brevo avec **suivi des clics coupé** (sinon le lien `#jeton` casse), SuperPDP.
- [ ] Premier email transféré réel reçu par Brevo (jeton à confirmer, ADR-045).
- [ ] Restauration manuelle de la sauvegarde réussie une fois (`docs/ops-backup.md`).

## 8. Relecture d'Apple (TestFlight externe)

- [ ] Compte de démonstration actif seulement pendant la relecture (`REVIEW_DEMO_EMAIL` et `REVIEW_DEMO_CODE` dans Coolify, avertissement visible dans le journal de l'API).
- [ ] Relecture passée → les deux variables **vidées** et l'API redéployée ; le code fixe ne marche plus (essai).
