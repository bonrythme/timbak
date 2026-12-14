import { and, desc, eq, sql } from "drizzle-orm";
import type { Tx } from "./org-context.js";
import { activityInsights } from "./schema/analytics.js";

/*
 * T2.6 étape 1 (ADR-036) — essais de « Analyser mon mois ». Une ligne `EN_COURS` par appel payé (l'essai), puis une
 * ligne de fin liée. Verrou court par entreprise et par période (double clic, deux onglets) : la transaction qui
 * réserve l'essai est validée AVANT l'appel à l'assistant, aucune transaction n'est ouverte pendant l'appel.
 */

const ORG = sql`nullif(current_setting('app.org_id', true), '')::uuid`;

/** Au plus 2 appels payés par jeu de chiffres (les pannes du fournisseur ne comptent pas). */
export const MAX_INSIGHT_ATTEMPTS = 2;
/** Un essai sans fin depuis plus longtemps est tenu pour perdu (serveur arrêté pendant l'appel). */
export const INSIGHT_ATTEMPT_TIMEOUT_MS = 2 * 60_000;

export interface InsightsKey {
  periodStart: string;
  periodEnd: string;
  sha256: string;
}
export type BeginInsights =
  | { status: "OK"; insights: unknown }
  | { status: "EN_COURS" }
  | { status: "PAS_DE_CONSTAT" }
  | { status: "GO"; attemptId: string };

/**
 * Réserve un essai (à appeler dans sa propre transaction courte). `mayCall` est lu sous le verrou, juste avant
 * l'insertion : budget atteint → aucun essai n'est écrit.
 */
export async function beginInsightsAttempt(tx: Tx, k: InsightsKey, userId: string, mayCall: () => Promise<boolean>): Promise<BeginInsights | { status: "BUDGET" }> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended('insights:' || current_setting('app.org_id', true) || ':' || ${k.periodStart}, 0))`);
  const rows = await tx
    .select({
      id: activityInsights.id,
      outcome: activityInsights.outcome,
      attemptId: activityInsights.attemptId,
      insights: activityInsights.insights,
      // Horloge de la base : la même pour tous les serveurs.
      fresh: sql<boolean>`${activityInsights.createdAt} > now() - make_interval(secs => ${INSIGHT_ATTEMPT_TIMEOUT_MS / 1000})`,
    })
    .from(activityInsights)
    .where(and(eq(activityInsights.periodStart, k.periodStart), eq(activityInsights.figuresSha256, k.sha256)))
    .orderBy(desc(activityInsights.createdAt));
  const ok = rows.find((r) => r.outcome === "OK");
  if (ok) return { status: "OK", insights: ok.insights };
  const finished = new Map(rows.filter((r) => r.attemptId).map((r) => [r.attemptId!, r.outcome]));
  const attempts = rows.filter((r) => r.outcome === "EN_COURS");
  const pending = attempts.some((a) => !finished.has(a.id) && a.fresh);
  if (pending) return { status: "EN_COURS" };
  const counted = attempts.filter((a) => finished.get(a.id) !== "ECHEC").length;
  if (counted >= MAX_INSIGHT_ATTEMPTS) return { status: "PAS_DE_CONSTAT" };
  if (!(await mayCall())) return { status: "BUDGET" };
  const [row] = await tx
    .insert(activityInsights)
    .values({ organizationId: ORG, periodStart: k.periodStart, periodEnd: k.periodEnd, figuresSha256: k.sha256, outcome: "EN_COURS", createdBy: userId })
    .returning({ id: activityInsights.id });
  return { status: "GO", attemptId: row!.id };
}

/** Nombre d'essais déjà comptés pour ces chiffres (après la fin de l'essai en cours). */
export async function countInsightRejections(tx: Tx, k: InsightsKey): Promise<number> {
  const rows = await tx
    .select({ outcome: activityInsights.outcome })
    .from(activityInsights)
    .where(and(eq(activityInsights.periodStart, k.periodStart), eq(activityInsights.figuresSha256, k.sha256)));
  return rows.filter((r) => r.outcome === "REJETE").length;
}

/** Fin d'un essai : `OK` (constats gardés), `REJETE` (réponse refusée, compte) ou `ECHEC` (panne, ne compte pas). */
export async function finishInsightsAttempt(
  tx: Tx,
  k: InsightsKey,
  attemptId: string,
  userId: string,
  end: { outcome: "OK"; insights: unknown; model: string } | { outcome: "REJETE" | "ECHEC"; model?: string },
): Promise<void> {
  await tx.insert(activityInsights).values({
    organizationId: ORG,
    periodStart: k.periodStart,
    periodEnd: k.periodEnd,
    figuresSha256: k.sha256,
    outcome: end.outcome,
    attemptId,
    insights: end.outcome === "OK" ? end.insights : null,
    model: end.model ?? null,
    createdBy: userId,
  });
}

/** Dernière analyse réussie d'une période, avec l'empreinte des chiffres qu'elle a lus. */
export async function latestInsights(tx: Tx, periodStart: string): Promise<{ insights: unknown; sha256: string; createdAt: Date } | null> {
  const [r] = await tx
    .select()
    .from(activityInsights)
    .where(and(eq(activityInsights.periodStart, periodStart), eq(activityInsights.outcome, "OK")))
    .orderBy(desc(activityInsights.createdAt))
    .limit(1);
  return r ? { insights: r.insights, sha256: r.figuresSha256, createdAt: r.createdAt } : null;
}
