import { eq, sql } from "drizzle-orm";
import { DEFAULT_PLANNING_RULES, TRADE_PACKS, type PlanningRules, type TradePack } from "@timbak/shared";
import type { Tx } from "./org-context.js";
import { organizations } from "./schema/organizations.js";
import { planningSettings } from "./schema/planning.js";

/* Règles du planning (T4.1, ADR-044) : une ligne par entreprise, valeurs par défaut tant que rien n'est réglé. */
const orgId = sql<string>`nullif(current_setting('app.org_id', true), '')::uuid`;

export async function getPlanningRules(tx: Tx): Promise<PlanningRules> {
  const [r] = await tx.select().from(planningSettings).limit(1);
  if (!r) return { ...DEFAULT_PLANNING_RULES };
  return {
    bufferMinutes: r.bufferMinutes,
    noticeDays: r.noticeDays,
    parallelJobs: r.parallelJobs,
    defaultDurationMinutes: r.defaultDurationMinutes,
    breakStart: r.breakStart,
    breakEnd: r.breakEnd,
  };
}

export async function putPlanningRules(tx: Tx, rules: PlanningRules): Promise<PlanningRules> {
  const values = {
    bufferMinutes: rules.bufferMinutes,
    noticeDays: rules.noticeDays,
    parallelJobs: rules.parallelJobs,
    defaultDurationMinutes: rules.defaultDurationMinutes,
    breakStart: rules.breakStart,
    breakEnd: rules.breakEnd,
  };
  await tx
    .insert(planningSettings)
    .values({ organizationId: orgId, ...values })
    .onConflictDoUpdate({ target: planningSettings.organizationId, set: { ...values, updatedAt: sql`now()` } });
  return getPlanningRules(tx);
}

/** Métier de l'entreprise (libellé des missions : Chantier, Intervention…). */
export async function orgTradePack(tx: Tx): Promise<TradePack | null> {
  const [o] = await tx.select({ p: organizations.tradePack }).from(organizations).where(eq(organizations.id, orgId)).limit(1);
  const p = o?.p ?? null;
  return p && (TRADE_PACKS as readonly string[]).includes(p) ? (p as TradePack) : null;
}
