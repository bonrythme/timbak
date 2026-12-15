import { and, eq, sql } from "drizzle-orm";
import {
  canChangeMissionStatus,
  FIELD_AI_CLAIM_STALE_MS,
  MAX_FIELD_AI_ATTEMPTS,
  OPEN_MISSION_STATUSES,
  SWEEP_WINDOW_DAYS,
  VOCAL_RETENTION_DAYS,
  type AdminMissionDTO,
  type NewSuggestion,
  type SuggestionDTO,
} from "@timbak/shared";
import { changeStatus, getMission } from "./missions.js";
import type { Db, Tx } from "./org-context.js";
import { catalogItems } from "./schema/catalog.js";
import { fieldReportTranscripts, missionSuggestions } from "./schema/field-ai.js";
import { fieldReports, missions } from "./schema/missions.js";

/*
 * Vocaux du terrain mis par écrit et rangés (T3.2 étape 2, ADR-040). Écriture par les tâches de fond (SYSTEM), lecture
 * et décision par le dirigeant (ADMIN) ; la RLS refuse tout au salarié. Chaque prise est un seul UPDATE conditionnel :
 * deux exécutions simultanées n'en obtiennent qu'une, une prise abandonnée est reprise au bout de 10 minutes, et
 * `next_retry_at` fait attendre le délai prévu même au rattrapage (ajustements 2 et 3 de Nicolas).
 */
const orgId = sql<string>`nullif(current_setting('app.org_id', true), '')::uuid`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ts = (d: Date) => sql`${d.toISOString()}::timestamptz`;
const staleBefore = (now: Date) => ts(new Date(now.getTime() - FIELD_AI_CLAIM_STALE_MS));
const due = (col: typeof fieldReportTranscripts.nextRetryAt, now: Date) => sql`(${col} IS NULL OR ${col} <= ${ts(now)})`;

/** Crée la ligne « à faire » d'un vocal (rien pour une photo, rien si elle existe déjà). SYSTEM. */
export async function ensureTranscript(tx: Tx, reportId: string): Promise<void> {
  if (!UUID.test(reportId)) return;
  await tx.execute(sql`
    insert into field_report_transcripts (report_id, organization_id)
    select r.id, r.organization_id from field_reports r where r.id = ${reportId} and r.kind = 'VOCAL'
    on conflict (report_id) do nothing`);
}

export interface ClaimedVocal {
  reportId: string;
  missionId: string;
  mime: string;
  durationMs: number;
  attempts: number;
}

/** Prend un vocal à mettre par écrit (un seul gagnant). `null` : déjà pris, fini, en attente de délai, ou effacé. */
export async function claimTranscript(tx: Tx, reportId: string, now: Date): Promise<ClaimedVocal | null> {
  if (!UUID.test(reportId)) return null;
  const t = fieldReportTranscripts;
  const rows = await tx
    .update(t)
    .set({ status: "EN_COURS", claimedAt: now, attempts: sql`${t.attempts} + 1` })
    .where(
      and(
        eq(t.reportId, reportId),
        sql`(${t.status} = 'A_FAIRE' OR (${t.status} = 'EN_COURS' AND ${t.claimedAt} < ${staleBefore(now)}))`,
        sql`${t.attempts} < ${MAX_FIELD_AI_ATTEMPTS}`,
        due(t.nextRetryAt, now),
        sql`exists (select 1 from field_reports r where r.id = ${t.reportId} and r.purged_at is null)`,
      ),
    )
    .returning({ reportId: t.reportId, attempts: t.attempts });
  const row = rows[0];
  if (!row) return null;
  const [r] = await tx.select({ missionId: fieldReports.missionId, mime: fieldReports.mime, durationMs: fieldReports.durationMs }).from(fieldReports).where(eq(fieldReports.id, reportId));
  return { reportId, missionId: r!.missionId, mime: r!.mime, durationMs: r!.durationMs ?? 0, attempts: row.attempts };
}

/**
 * Texte reçu. Un texte vide (aucune parole) n'est jamais rangé : rien à classer, aucune carte (ajustement 4).
 * Renvoie `true` s'il reste à ranger.
 */
export async function saveTranscript(tx: Tx, reportId: string, r: { text: string; audioSeconds: number }, now: Date): Promise<boolean> {
  const text = r.text.slice(0, 20_000);
  const empty = text.trim() === "";
  await tx
    .update(fieldReportTranscripts)
    .set({ status: "FAITE", text, audioSeconds: r.audioSeconds, transcribedAt: now, failure: null, nextRetryAt: null, routeStatus: empty ? "FAITE" : "A_FAIRE" })
    .where(and(eq(fieldReportTranscripts.reportId, reportId), eq(fieldReportTranscripts.status, "EN_COURS")));
  return !empty;
}

/** Échec d'un essai : dernier essai (ou refus net) → ECHEC ; sinon retour « à faire » après `retryAt`. */
export async function releaseTranscript(tx: Tx, reportId: string, o: { failure: "TROP_LONG" | "REFUS" | "INDISPONIBLE" | "DELAI"; final: boolean; retryAt: Date | null }): Promise<void> {
  await tx
    .update(fieldReportTranscripts)
    .set(o.final ? { status: "ECHEC", failure: o.failure, nextRetryAt: null } : { status: "A_FAIRE", failure: null, nextRetryAt: o.retryAt })
    .where(and(eq(fieldReportTranscripts.reportId, reportId), eq(fieldReportTranscripts.status, "EN_COURS")));
}

export interface ClaimedRouting {
  reportId: string;
  missionId: string;
  text: string;
  attempts: number;
}

/** Prend un vocal mis par écrit à ranger (même mécanique que `claimTranscript`, ajustement 2). */
export async function claimRouting(tx: Tx, reportId: string, now: Date): Promise<ClaimedRouting | null> {
  if (!UUID.test(reportId)) return null;
  const t = fieldReportTranscripts;
  const rows = await tx
    .update(t)
    .set({ routeStatus: "EN_COURS", routeClaimedAt: now, routeAttempts: sql`${t.routeAttempts} + 1` })
    .where(
      and(
        eq(t.reportId, reportId),
        eq(t.status, "FAITE"),
        sql`(${t.routeStatus} = 'A_FAIRE' OR (${t.routeStatus} = 'EN_COURS' AND ${t.routeClaimedAt} < ${staleBefore(now)}))`,
        sql`${t.routeAttempts} < ${MAX_FIELD_AI_ATTEMPTS}`,
        due(t.nextRetryAt, now),
      ),
    )
    .returning({ text: t.text, attempts: t.routeAttempts });
  const row = rows[0];
  if (!row) return null;
  const [r] = await tx.select({ missionId: fieldReports.missionId }).from(fieldReports).where(eq(fieldReports.id, reportId));
  return { reportId, missionId: r!.missionId, text: row.text ?? "", attempts: row.attempts };
}

/** Rangement fini : la proposition (au plus une par vocal) ou rien. */
export async function saveRouting(tx: Tx, c: { reportId: string; missionId: string }, s: NewSuggestion | null): Promise<void> {
  if (s) {
    await tx
      .insert(missionSuggestions)
      .values({ organizationId: orgId, missionId: c.missionId, reportId: c.reportId, ...s })
      .onConflictDoNothing({ target: missionSuggestions.reportId });
  }
  await tx
    .update(fieldReportTranscripts)
    .set({ routeStatus: "FAITE", nextRetryAt: null })
    .where(and(eq(fieldReportTranscripts.reportId, c.reportId), eq(fieldReportTranscripts.routeStatus, "EN_COURS")));
}

export async function releaseRouting(tx: Tx, reportId: string, o: { final: boolean; retryAt: Date | null }): Promise<void> {
  await tx
    .update(fieldReportTranscripts)
    .set(o.final ? { routeStatus: "ECHEC", nextRetryAt: null } : { routeStatus: "A_FAIRE", nextRetryAt: o.retryAt })
    .where(and(eq(fieldReportTranscripts.reportId, reportId), eq(fieldReportTranscripts.routeStatus, "EN_COURS")));
}

/**
 * « Réessayer » (dirigeant, une fois par vocal) : un seul UPDATE conditionnel, donc un double clic ou deux onglets
 * ne relancent qu'une fois. Le vocal doit être celui de la mission de l'adresse (ajustement 4). Appelée en SYSTEM
 * par la route, après le contrôle du rôle ADMIN (le dirigeant n'écrit pas dans cette table).
 */
export async function retryTranscript(tx: Tx, missionId: string, reportId: string, now: Date): Promise<"RELANCE" | "DEJA_RELANCE" | "PAS_EN_ECHEC" | "INTROUVABLE"> {
  if (!UUID.test(missionId) || !UUID.test(reportId)) return "INTROUVABLE";
  const t = fieldReportTranscripts;
  const [r] = await tx.select({ purgedAt: fieldReports.purgedAt }).from(fieldReports).where(and(eq(fieldReports.id, reportId), eq(fieldReports.missionId, missionId)));
  if (!r) return "INTROUVABLE";
  const done = await tx
    .update(t)
    .set({ status: "A_FAIRE", attempts: 0, failure: null, nextRetryAt: null, manualRetryAt: now })
    .where(and(eq(t.reportId, reportId), eq(t.status, "ECHEC"), sql`${t.manualRetryAt} IS NULL`, sql`${r.purgedAt === null}`))
    .returning({ id: t.reportId });
  if (done.length > 0) return "RELANCE";
  const [cur] = await tx.select({ status: t.status, manualRetryAt: t.manualRetryAt }).from(t).where(eq(t.reportId, reportId));
  if (!cur) return "INTROUVABLE";
  return cur.status === "ECHEC" && cur.manualRetryAt !== null ? "DEJA_RELANCE" : "PAS_EN_ECHEC";
}

async function suggestionDto(tx: Tx, id: string): Promise<SuggestionDTO | null> {
  const [s] = await tx
    .select({
      id: missionSuggestions.id,
      intent: missionSuggestions.intent,
      summary: missionSuggestions.summary,
      statusHint: missionSuggestions.statusHint,
      incident: missionSuggestions.incident,
      catalogItemId: missionSuggestions.catalogItemId,
      state: missionSuggestions.state,
      catalogItemLabel: catalogItems.label,
    })
    .from(missionSuggestions)
    .leftJoin(catalogItems, eq(catalogItems.id, missionSuggestions.catalogItemId))
    .where(eq(missionSuggestions.id, id));
  return s ? { ...s, catalogItemLabel: s.catalogItemLabel ?? null } : null;
}

async function lockSuggestion(tx: Tx, missionId: string, id: string) {
  if (!UUID.test(missionId) || !UUID.test(id)) return null;
  const [s] = await tx
    .select({ id: missionSuggestions.id, intent: missionSuggestions.intent, statusHint: missionSuggestions.statusHint, state: missionSuggestions.state })
    .from(missionSuggestions)
    .where(and(eq(missionSuggestions.id, id), eq(missionSuggestions.missionId, missionId)))
    .for("update");
  return s ?? null;
}

export type DecideError = "INTROUVABLE" | "DEJA_DECIDEE" | "STATUT_IMPOSSIBLE";

/** « C'est noté », « Préparer un devis », « Voir l'article » (FAITE) ou « Écarter » (ECARTEE). ADMIN. */
export async function decideSuggestion(tx: Tx, missionId: string, id: string, decision: "FAITE" | "ECARTEE", by: string, now: Date): Promise<SuggestionDTO | { error: DecideError }> {
  const s = await lockSuggestion(tx, missionId, id);
  if (!s) return { error: "INTROUVABLE" };
  if (s.state !== "PROPOSEE") return { error: "DEJA_DECIDEE" };
  await tx.update(missionSuggestions).set({ state: decision, decidedBy: by, decidedAt: now }).where(eq(missionSuggestions.id, id));
  return (await suggestionDto(tx, id))!;
}

/** « Marquer terminé / commencé » : statut de la mission et décision dans la même transaction ; carte périmée → rien. */
export async function applyStatusSuggestion(tx: Tx, missionId: string, id: string, to: "COMMENCEE" | "TERMINEE", by: string, now: Date): Promise<{ mission: AdminMissionDTO; suggestion: SuggestionDTO } | { error: DecideError }> {
  const s = await lockSuggestion(tx, missionId, id);
  if (!s) return { error: "INTROUVABLE" };
  if (s.state !== "PROPOSEE") return { error: "DEJA_DECIDEE" };
  const [m] = await tx.select({ status: missions.status }).from(missions).where(eq(missions.id, missionId)).for("update");
  // Le changement demandé doit être celui que la carte affichait (revue I1) : jamais un autre.
  if (s.intent !== "STATUT" || !m || s.statusHint !== to || !OPEN_MISSION_STATUSES.includes(m.status) || !canChangeMissionStatus(m.status, to)) return { error: "STATUT_IMPOSSIBLE" };
  const mission = await changeStatus(tx, missionId, to, now);
  if ("error" in mission) return { error: "STATUT_IMPOSSIBLE" };
  await tx.update(missionSuggestions).set({ state: "FAITE", decidedBy: by, decidedAt: now }).where(eq(missionSuggestions.id, id));
  // Relue après la décision : « À regarder » doit déjà en tenir compte.
  return { mission: (await getMission(tx, missionId)) ?? mission, suggestion: (await suggestionDto(tx, id))! };
}

/**
 * Brouillon de devis réellement créé depuis une carte « Opportunité » (suivi T3.2, Nicolas 15/12) : la carte passe à
 * « Faite » dans la transaction qui crée le brouillon. Autre type, déjà décidée ou introuvable (RLS) : rien, false.
 */
export async function markOpportunityDone(tx: Tx, o: { suggestionId: string; by: string; now: Date }): Promise<boolean> {
  if (!UUID.test(o.suggestionId)) return false;
  const done = await tx
    .update(missionSuggestions)
    .set({ state: "FAITE", decidedBy: o.by, decidedAt: o.now })
    .where(and(eq(missionSuggestions.id, o.suggestionId), eq(missionSuggestions.intent, "OPPORTUNITE"), eq(missionSuggestions.state, "PROPOSEE")))
    .returning({ id: missionSuggestions.id });
  return done.length === 1;
}

/** Vocaux dont les octets doivent être effacés (texte gardé) : mis par écrit depuis plus de 90 jours. SYSTEM. */
export async function listVocalsToPurge(tx: Tx, now: Date, limit = 500): Promise<string[]> {
  const rows = await tx
    .select({ id: fieldReports.id })
    .from(fieldReportTranscripts)
    .innerJoin(fieldReports, eq(fieldReports.id, fieldReportTranscripts.reportId))
    .where(
      and(
        eq(fieldReportTranscripts.status, "FAITE"),
        // Aucune parole détectée : pas de texte à garder, le son reste (revue I4).
        sql`btrim(${fieldReportTranscripts.text}) <> ''`,
        sql`${fieldReportTranscripts.transcribedAt} < ${ts(now)} - make_interval(days => ${VOCAL_RETENTION_DAYS})`,
        sql`${fieldReports.purgedAt} IS NULL`,
      ),
    )
    .limit(limit);
  return rows.map((r) => r.id);
}

/**
 * Rattrapage (toutes les 5 min) : vocaux de moins de 7 jours oubliés par la file (panne), dont le délai d'attente est
 * passé. Les vocaux reçus avant l'étape 2, plus anciens, ne sont pas repris. SYSTEM.
 */
export async function listVocalsToSweep(tx: Tx, now: Date): Promise<{ transcribe: string[]; route: string[] }> {
  const rows = await tx.execute<{ id: string; what: "T" | "R" }>(sql`
    select r.id, case when t.status = 'FAITE' then 'R' else 'T' end as what
    from field_reports r left join field_report_transcripts t on t.report_id = r.id
    where r.kind = 'VOCAL' and r.purged_at is null
      and coalesce(t.manual_retry_at, r.received_at) > ${ts(now)} - make_interval(days => ${SWEEP_WINDOW_DAYS})
      and (t.next_retry_at is null or t.next_retry_at <= ${ts(now)})
      and (
        t.report_id is null
        or (t.status = 'A_FAIRE' and t.attempts < ${MAX_FIELD_AI_ATTEMPTS})
        or (t.status = 'EN_COURS' and t.claimed_at < ${staleBefore(now)} and t.attempts < ${MAX_FIELD_AI_ATTEMPTS})
        or (t.status = 'FAITE' and (t.route_status = 'A_FAIRE' or (t.route_status = 'EN_COURS' and t.route_claimed_at < ${staleBefore(now)} and t.route_attempts < ${MAX_FIELD_AI_ATTEMPTS})))
      )
    order by r.received_at
    limit 500`);
  return { transcribe: rows.filter((r) => r.what === "T").map((r) => r.id), route: rows.filter((r) => r.what === "R").map((r) => r.id) };
}

/**
 * Prises abandonnées (worker arrêté, erreur après l'appel) alors que les 3 essais sont consommés : jamais bloquées
 * « en cours » ; la mise par écrit passe en échec ([Réessayer] possible), le rangement aussi (texte toujours lisible).
 * Appelé par le rattrapage. SYSTEM. Revue I3.
 */
export async function failExhaustedClaims(tx: Tx, now: Date): Promise<number> {
  const t = fieldReportTranscripts;
  const a = await tx
    .update(t)
    .set({ status: "ECHEC", failure: "INDISPONIBLE", nextRetryAt: null })
    .where(and(eq(t.status, "EN_COURS"), sql`${t.claimedAt} < ${staleBefore(now)}`, sql`${t.attempts} >= ${MAX_FIELD_AI_ATTEMPTS}`))
    .returning({ id: t.reportId });
  const b = await tx
    .update(t)
    .set({ routeStatus: "ECHEC" })
    .where(and(eq(t.status, "FAITE"), eq(t.routeStatus, "EN_COURS"), sql`${t.routeClaimedAt} < ${staleBefore(now)}`, sql`${t.routeAttempts} >= ${MAX_FIELD_AI_ATTEMPTS}`))
    .returning({ id: t.reportId });
  return a.length + b.length;
}

/** Entreprises ayant du travail « terrain » (fonction SECURITY DEFINER réservée aux tâches de fond). */
export async function listOrgsWithVocalWork(db: Db, now: Date): Promise<string[]> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.role', 'SYSTEM', true)`);
    const rows = await tx.execute<{ id: string }>(sql`select o as id from fieldjobs_private.orgs_with_vocal_work(${ts(now)}) o`);
    return rows.map((r) => r.id);
  });
}
