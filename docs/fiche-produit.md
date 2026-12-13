# Fiche Produit — Super Assistant de Direction IA (Micro-entreprises & TPE)

## 1. Vision & Cible
* **Promesse :** Agir comme un **bras droit opérationnel** qui absorbe la charge mentale administrative, sécurise la trésorerie et protège la réputation du dirigeant. L'assistant prépare le travail en arrière-plan ; le dirigeant tranche en un clic.
* **Cible :** Dirigeants de **micro-entreprises** et de **TPE (1 à 10 salariés)**, souvent néophytes en informatique, qui gèrent seuls l'administratif pendant que leur équipe assure le terrain.
* **Périmètre fiscal V1 :**
  * **Micro-entreprises :** calcul des cotisations URSSAF sur CA, livre des recettes, suivi et projection des seuils de TVA.
  * **TPE avec salariés :** facturation, stock, planning, dossiers administratifs clients et remontées terrain. *(Hors périmètre V1 : paie, DSN et comptabilité de bilan.)*
* **Format :** SaaS hybride — application téléchargeable (Desktop + Mobile Mode Terrain) connectée à un backend hébergé sur VPS Europe, vendu par abonnement mensuel (premier jalon : 460 clients actifs).

---

## 2. Prise de poste en moins de 2 minutes (Cadrage SIRET / NAF)
1. **Identification instantanée :** Saisie du **SIRET** $\rightarrow$ appel à l'API publique INSEE (Sirene) pour récupérer raison sociale, adresse, forme juridique et code NAF.
2. **Pack Métier automatique :** Le code NAF active le vocabulaire adapté (*Chantier, Intervention, Commande, Dossier*), les modules pertinents (stock, dossiers primes) et les modèles de pièces attendues.
3. **Paramétrage fiscal fiable :** Les taux URSSAF et TVA ne sont jamais devinés depuis l'INSEE. Ils proviennent d'une **table versionnée par territoire** (France métropolitaine, La Réunion et autres DOM) et par date d'effet, confirmée par le dirigeant.
4. **Personnalisation express :** 3 questions courtes (ou import de **2 anciennes factures/devis PDF**) pour générer la **Mémoire d'entreprise** (catalogue, tarifs moyens, rythme d'agenda, ton client).
5. **Premier succès en 90 secondes :** Dictée d'un premier devis ou import d'une facture avant même de demander une connexion bancaire ou agenda.

---

## 3. Le Cycle de Vie Complet (Boucle fermée sans trou)

### A. Les 5 portes d'entrée (Zéro saisie manuelle)
* Voix et texte naturel (dictée de devis, factures, notes post-appel de 15 s).
* Lien de demande client structuré + transfert d'email en 1 clic (lecture filtrée de boîte mail en V2).
* Portail de dépôt sécurisé sans compte pour les pièces administratives clients.
* Transfert photo/email des factures fournisseurs.
* Agenda synchronisé (Google/Outlook) et agrégation bancaire DSP2 (Bridge/Powens en V2, pointage 1 clic en V1).

### B. Avant-vente : Planning & Stock sans erreur
* **Planning :** Synchronisé sur l'agenda existant + 3 règles (plages réservables, marge de sécurité, délai de prévenance).
* **Stock vendable :** $\text{Stock physique} - \text{Stock réservé}$ (réservé automatiquement à la signature du devis, sorti à la facturation).
* **Protocole feu tricolore :** **Vert** (disponible $\rightarrow$ pré-devis prêt), **Orange** (délai de réapprovisionnement proposé), **Rouge** (sur-mesure/ambigu $\rightarrow$ question courte au dirigeant).

### C. Exécution : Dossiers Administratifs Clients (Primes / Aides)
* Création automatique de la checklist de pièces dès la signature d'un devis éligible (ex. Prime EDF, CEE, MaPrimeRénov').
* Lien de dépôt photo simple pour le client.
* **Contrôle qualité IA immédiat :** détection des photos floues, mauvaises dates ou incohérences d'adresse, puis relances ciblées jusqu'à l'export d'un dossier ZIP conforme prêt à déposer.

### D. Facturation, Encaissement & Anticipation
* **Conformité Factur-X :** Réception obligatoire via Plateforme Agréée depuis le **1er septembre 2026** ; émission et e-reporting obligatoires au **1er septembre 2027**. Immutabilité légale des factures émises (conservation 10 ans, correction par avoir uniquement).
* **Relances d'impayés :** Séquences à J+3, J+10 et J+20 avec ton adapté (approbation 1 clic par envoi en V1).
* **Trésorerie nette :** Calcul du **vrai disponible** (net d'URSSAF) et tenue automatique du livre des recettes.
* **Anticipation :** Projection de la date de dépassement du seuil de TVA, détection des trous d'air de CA, alertes sur échéances invisibles (RC Pro, CFE, décennale) à J-30 et **Radar à promesses** clients.

---

## 4. Moteur Universel de Remontées Terrain (TPE)
* **Objet unique :** `Mission` (libellé caméléon selon le code NAF).
* **Interface salarié (« Mode Terrain ») :** Ultra-épurée, résiliente hors-ligne, **2 boutons uniquement (Photo + Vocal)**. Accès strictement cloisonné (RBAC serveur) : aucune donnée financière visible.
* **Routeur IA à 4 intentions invariables :**
  1. *Statut / Avancement* $\rightarrow$ Met à jour le planning et prépare la facture de solde.
  2. *Preuve / Conformité* $\rightarrow$ Contrôle qualité IA immédiat + classement dans le dossier client.
  3. *Ressource / Incident* $\rightarrow$ Ajuste le stock, prépare la commande fournisseur ou alerte le dirigeant.
  4. *Opportunité commerciale* $\rightarrow$ Crée une carte d'action / pré-devis dans le briefing du dirigeant.

---

## 5. Cœur IA Borné (SOUL, Heartbeat & Sécurité)
* **Posture (`SOUL`) :** Sobre, direct, calme, protecteur, zéro jargon, silence par défaut quand tout roule.
* **Boucle proactive (`Heartbeat`) :** Le code surveille gratuitement, l'IA ne se réveille que s'il y a matière à agir :
  * **07h30 :** Briefing matinal (3 priorités max ; 0 appel LLM si rien à signaler).
  * **16h30 :** Filet de sécurité sur les promesses clients non tenues (brouillon de report élégant).
  * **Temps réel :** Webhooks sur remontées terrain, dépôts clients et virements bancaires.
* **3 niveaux d'autonomie (Défense anti-Prompt Injection) :**
  * **Niveau 1 (Autonome interne) :** Lecture, calculs déterministes (jamais par le LLM), classement interne réversible.
  * **Niveau 2 (Brouillon obligatoire) :** Toute action externe écrit dans `pending_actions` (`PENDING_APPROVAL`). Exécution différée de **5 secondes** après clic dirigeant pour permettre l'annulation.
  * **Niveau 3 (Verrouillé — Hors portée IA) :** Paiements, déclarations URSSAF, avoirs, suppressions définitives.

---

## 6. Standards UX Anti-Surcharge Mentale
* **Règle des 3 secondes :** 1 écran = 1 intention, 1 seul CTA principal, **maximum 3 cartes** sur le briefing d'accueil.
* **Confort visuel :** Police sans-serif $\ge 16\text{ px}$, `tabular-nums` sur les montants, contraste $\ge 4.5:1$ au bureau et $7:1$ en Mode Terrain (plein soleil). Zéro pastille rouge numérique.
* **Ergonomie terrain :** Cibles tactiles $\ge 48 \times 48\text{ px}$, actions principales en bas d'écran (*Thumb Zone*), bandeau **[Annuler]** de 5 s après chaque validation.
* **Hors-ligne sûr :** Création de brouillons locaux uniquement ; numérotation séquentielle légale attribuée exclusivement par le serveur.

---

## 7. Stack Technique & Conformité UE
* **Architecture :** Monorepo TypeScript (`apps/desktop`, `apps/mobile`, `apps/api`, `packages/shared`, `packages/db`).
* **Apps :** Tauri v2 (Desktop) + Capacitor (Mobile) avec UI React / Tailwind CSS / shadcn/ui 100 % partagée et SQLite local hors-ligne.
* **Backend & BDD :** Node.js 22 LTS + Fastify + Zod + BullMQ (Redis) + PostgreSQL 16 (Drizzle ORM + **Row Level Security** multi-tenant) sur VPS Europe (Coolify) avec sauvegardes quotidiennes chiffrées vers S3 UE.
* **Sous-traitants UE (données métier) :** Mistral AI (LLM & Vision), Gladia (Voix STT), Brevo (Emails), SuperPDP (Factur-X / PA), Bridge (Banque DSP2 en V2).
* **Monétisation :** Stripe Billing (strictement limité à l'abonnement SaaS du dirigeant).

---

## 8. Coûts & Rentabilité (Ordres de grandeur)
* **Coût d'infrastructure cible :** $< 2\text{ €}$ / utilisateur actif / mois (VPS fixe ~40–80 €/mois pour 460 clients + coûts variables API IA/PA/Banque maîtrisés par plafonds mensuels).
* **Positionnement tarifaire :** Abonnement entre **15 € et 25 € HT / mois** (base micro-entreprise) + palier TPE par salarié terrain $\rightarrow$ marge brute cible $> 85\%$.