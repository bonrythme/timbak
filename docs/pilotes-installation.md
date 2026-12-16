# Installer Timbak (entreprises pilotes)

Guide à envoyer aux pilotes, avec le lien `https://dl.timbak.app`. Les applications des pilotes ne sont pas encore « signées » par Microsoft ou Apple (ce sera fait à l'ouverture payante, ADR-049) : chaque système affiche donc un avertissement la première fois. Ce guide dit, écran par écran, quoi toucher.

> **Pour Nicolas :** les emplacements `[Capture …]` sont à remplir avec de vraies captures faites sur une vraie machine, au premier essai (les textes exacts des systèmes changent selon les versions : corriger le guide s'ils diffèrent). Ranger les images dans `docs/pilotes-installation/`.

---

## Ordinateur Windows

1. Sur `dl.timbak.app`, cliquez sur **Télécharger pour Windows**. Le navigateur peut dire que le fichier « n'est pas couramment téléchargé » : cliquez sur les trois points, puis **Conserver**, puis **Conserver quand même**.
   `[Capture 1 : avertissement du navigateur]`
2. Ouvrez le fichier `Timbak-Windows.msi`.
3. Une fenêtre bleue s'affiche : **« Windows a protégé votre ordinateur »**. Cliquez sur **Informations complémentaires**…
   `[Capture 2 : fenêtre bleue]`
4. …puis sur **Exécuter quand même**.
   `[Capture 3 : bouton « Exécuter quand même »]`
5. Suivez l'installation (Suivant, Installer, Terminer). Timbak apparaît dans le menu Démarrer.

## Ordinateur Mac

1. Sur `dl.timbak.app`, cliquez sur **Télécharger pour Mac**, puis ouvrez `Timbak-Mac.dmg`.
2. Faites glisser l'icône **Timbak** sur le dossier **Applications**.
   `[Capture 1 : fenêtre du .dmg]`
3. Ouvrez Timbak depuis le dossier Applications. Le Mac refuse : « Timbak n'a pas été ouvert » (ou « Apple n'a pas pu vérifier… »). Cliquez sur **Terminé** (ou **OK**).
   `[Capture 2 : refus du Mac]`
4. Ouvrez **Réglages Système** > **Confidentialité et sécurité**, descendez jusqu'à « Sécurité » : une ligne parle de Timbak. Cliquez sur **Ouvrir quand même**, puis confirmez avec votre mot de passe du Mac.
   `[Capture 3 : bouton « Ouvrir quand même »]`
5. La prochaine fois, Timbak s'ouvre normalement.
6. La première dictée d'un devis demande l'accès au micro : cliquez sur **Autoriser**.

> **Pour Nicolas :** si le Mac dit que l'application est « endommagée » au lieu de proposer « Ouvrir quand même », ne pas donner de commande Terminal aux pilotes : me renvoyer le message exact (la signature locale gratuite, prévue pour éviter ce cas, n'aurait pas pris).

## Téléphone Android

1. Ouvrez `dl.timbak.app` **sur le téléphone**, touchez **Télécharger pour Android**. Si le navigateur prévient que le fichier peut être dangereux, touchez **Télécharger quand même**.
2. Ouvrez le fichier téléchargé (notification ou dossier Téléchargements).
3. Le téléphone dit que l'installation depuis cette source n'est pas autorisée : touchez **Paramètres**, activez **Autoriser cette source**, puis revenez.
   `[Capture 1 : autoriser cette source]`
4. Touchez **Installer**. Si Google Play Protect affiche un avertissement, touchez **Plus de détails** puis **Installer quand même**.
   `[Capture 2 : Play Protect]`
5. Ouvrez Timbak. La première photo ouvre l'appareil photo du téléphone ; le premier vocal demande l'accès au micro : touchez **Autoriser**.

Pour une mise à jour : refaire les étapes 1, 2 et 4. Ce qui attendait d'être envoyé est gardé.

## iPhone

1. Vous recevez un email d'Apple « Vous êtes invité à tester Timbak ».
2. Installez d'abord l'application **TestFlight** depuis l'App Store (elle est gratuite et vient d'Apple).
3. Revenez à l'email et touchez **View in TestFlight** (ou « Afficher dans TestFlight »), puis **Accepter** et **Installer**.
   `[Capture 1 : TestFlight, bouton Installer]`
4. Ouvrez Timbak. La première photo demande l'accès à l'appareil photo, le premier vocal l'accès au micro : touchez **Autoriser**.

Les mises à jour arrivent dans TestFlight. Une version TestFlight fonctionne 90 jours : une nouvelle version sera envoyée avant.

---

## Si quelque chose bloque

Répondez à l'email qui vous a envoyé le lien, avec une photo de l'écran.
