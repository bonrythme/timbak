# Fournisseurs de l'assistant : réglages à faire à la main (ADR-015, ADR-023)

Ces réglages ne peuvent pas être faits par le code. À cocher **avant la mise en ligne** (T4.3) et à revérifier une fois par an.
Faits vérifiés sur la documentation officielle le 13/12/2026 ; la revérifier avant toute modification.

## Mistral AI
- [ ] Formule payante (la formule gratuite autorise l'entraînement sur nos données).
- [ ] Admin › Privacy : **désactiver « Anonymous improvement data »** (entraînement sur nos données).
- [ ] Facultatif, recommandé : demander la **rétention zéro** au support (motif : données d'entreprises clientes). Elle ne couvre que les appels sans état (c'est notre cas).
- [ ] Clé dans `MISTRAL_API_KEY` et modèle dans `MISTRAL_MODEL` (fichier `.env` du serveur). Le modèle doit avoir un tarif dans `packages/shared/src/ai/prices.ts` ; le serveur vérifie au démarrage qu'il est servi par `https://api.eu.mistral.ai`.
- [ ] Import de factures (ADR-024) : `MISTRAL_OCR_MODEL=mistral-ocr-4-1`. Au démarrage, si ce modèle n'est pas servi par l'adresse européenne, le journal l'indique et le bouton d'import reste caché (les 3 questions marchent toujours). Disponibilité en Europe non confirmée au 13/12/2026 : à vérifier au premier démarrage. Les PDF sont envoyés en ligne (jamais via l'API Files) et ne sont jamais conservés par Timbak.
- À savoir : l'adresse européenne coûte 10 % de plus (déjà compté) ; la gestion du compte (clés, facturation) peut être traitée hors UE, aucune donnée métier n'y passe (à noter au registre RGPD).

## Gladia
- [ ] Créer le compte **sur eu.app.gladia.io** (région Europe : compte et clés sont propres à la région).
- [ ] Settings › Data retention : **désactiver l'entraînement** (activé par défaut sur Free et Self-serve).
- [ ] Clé dans `GLADIA_API_KEY`.
- À savoir : le serveur supprime chaque transcription chez Gladia dès qu'elle est lue (`DELETE`) ; sans cela, audio et texte sont gardés 3 semaines.

## Changement de prix
Ajouter une **nouvelle version** dans `packages/shared/src/ai/prices.ts` (jamais modifier une version existante), avec la source et la date, puis la passer en `CURRENT_PRICE_VERSION`.
