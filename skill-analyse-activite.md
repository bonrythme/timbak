# Skill : Analyse d'activité & Pilotage de gestion (TIMBAK)

> **Rôle de cette skill :** Guider Claude lors de la conception et du développement de la tranche `T2.6` (Analyse d'activité & Rentabilité). Elle remplace un DAF classique en l'adaptant strictement à l'architecture TIMBAK (code déterministe + IA bornée, zéro jargon, zéro conseil fiscal réglementé).

---

## 1. Périmètre & Limites légales (Non négociable)
- **Ce que le module fait :** Pilotage analytique de gestion (rentabilité par client, par type de mission/commande, répartition des frais saisis par catégorie, taux de transformation des devis, délai moyen d'encaissement, évolution mensuelle du CA et de la marge estimée).
- **Ce que le module ne fait JAMAIS (hors périmètre V1 & activités réglementées) :**
  - Aucun bilan comptable officiel, compte de résultat certifié ou liasse fiscale.
  - Aucun calcul de paie, masse salariale ou DSN.
  - Aucun conseil d'optimisation fiscale ou de rémunération du dirigeant.
- **Terminologie obligatoire à l'écran :** Utiliser **« Analyse d'activité »** ou **« Rentabilité »**.
- **Mots interdits à l'écran :** Bilan comptable, EBE, BFR, SIG, marge contributive, compte de résultat, ratios financiers. Parler en langage dirigeant : *« Ce qui vous rapporte le plus »*, *« Vos meilleurs clients »*, *« Frais en hausse ce mois-ci »*.

---

## 2. Contexte dynamique (issu de la Mémoire d'entreprise — `T1.1`)
Ne jamais coder en dur un profil d'entreprise. Les analyses et la lecture dirigeant s'adaptent dynamiquement aux données de l'organisation stockées en base :
- `legal_form` & `tax_regime` (ex. micro-entreprise, EURL, SASU, SARL) → adapte les libellés (ex. *Recettes & URSSAF* en micro vs *Chiffre d'affaires HT & Marge* en TPE).
- `naf_code` & `mission_label` (ex. *Commande*, *Dossier*, *Intervention*, *Chantier*) → adapte le vocabulaire des cartes.
- `active_employees_count` → calibre les commentaires sans jamais calculer de paie.
- `annual_revenue_ytd_cents` → calculé en temps réel depuis les factures émises.
- `has_accountant` (`boolean`) :
  - Si `true` : afficher le bouton **« Exporter pour mon comptable (PDF / CSV) »** et orienter les questions comptables complexes vers lui.
  - Si `false` : afficher des rappels pédagogiques simples (ex. dates d'échéance TVA/URSSAF, conservation des justificatifs).

---

## 3. Séparation stricte : Calcul déterministe vs Lecture IA

### Couche 1 : Moteur de calcul pur (`packages/shared/src/analytics/`)
**Règle absolue : le LLM ne calcule jamais.** Toutes les métriques sont calculées en TypeScript pur (montants en centimes entiers `integer`, taux en points de base `basisPoints`) et couvertes par des tests unitaires Vitest :
1. **Évolution mensuelle :** CA facturé HT/TTC, encaissements pointés, frais enregistrés, marge brute estimée (`CA HT − achats/frais directs`) sur M vs M-1 et 12 mois glissants.
2. **Rentabilité par client :** Top clients par CA et par marge estimée, part du Top 3 dans le CA total (alerte de dépendance si > 50 %).
3. **Rentabilité par type de mission / prestation :** Classement des prestations ou produits les plus rentables.
4. **Répartition des frais :** Total par catégorie de dépense et variation en % par rapport à la moyenne des 3 mois précédents.
5. **Santé commerciale :** Taux de transformation des devis (`acceptés / envoyés`) et délai moyen d'encaissement en jours.

### Couche 2 : Synthèse dirigeant via Mistral AI (`apps/api/src/providers/mistral.ts`)
- **Déclenchement :** Uniquement à la demande du dirigeant (clic sur *« Analyser mon mois »*) ou 1 fois par mois dans le briefing si le plafond mensuel IA (ADR-011) le permet.
- **Entrée :** Uniquement le JSON des chiffres déjà calculés par la Couche 1 + le contexte dynamique de l'organisation. Aucun texte brut non filtré.
- **Sortie structurée Zod obligatoire :** Maximum **3 constats calmes et actionnables** (`insights: Array<{ title: string, observation: string, severity: 'ok' | 'attention' | 'alert', suggested_action?: string }>`).
- **Posture :** Sobre, factuel, protecteur, sans culpabilisation. Si tout est sain, le dire en une ligne.

---

## 4. Règles d'interface & Sécurité
- **Accès strict `ADMIN` uniquement :** Aucune route ni aucun écran d'analyse d'activité n'est accessible au rôle `FIELD` (vérification serveur + RLS PostgreSQL sur `organization_id`).
- **Règle des 3 secondes :** 1 écran clair en thème Chrome Dark, `tabular-nums` sur tous les montants, police ≥ 16 px, 3 cartes de synthèse maximum en haut, puis tableaux épurés et bouton d'export PDF/CSV.
- **Transparence des données V1 :** Indiquer discrètement en bas d'écran que l'analyse repose sur les *factures émises et frais enregistrés dans TIMBAK* (les frais bancaires non saisis seront intégrés automatiquement en V2 avec Bridge).