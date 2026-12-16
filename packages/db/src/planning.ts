import { and, asc, eq, sql } from "drizzle-orm";
import { companyMemorySchema, DEFAULT_PLANNING_RULES, EMPTY_COMPANY_MEMORY, TRADE_PACKS, type CompanyMemory, type PlanningRules, type TradePack, type WeekDay } from "@timbak/shared";
import type { Tx } from "./org-context.js";
import { missions } from "./schema/missions.js";
import { companyMemory } from "./schema/onboarding.js";
import { organizations } from "./schema/organizations.js";
import { planningSettings } from "./schema/planning.js";
import { clients } from "./schema/quotes.js";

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

// ---------------------------------------------------------------- Jours et heures (Mémoire d'entreprise)

export interface WorkTime {
  workDays: WeekDay[];
  workHours: { start: string; end: string } | null;
}

async function readMemory(tx: Tx): Promise<CompanyMemory> {
  const [m] = await tx.select({ data: companyMemory.data }).from(companyMemory).limit(1);
  const parsed = m ? companyMemorySchema.safeParse(m.data) : null;
  return parsed?.success ? parsed.data : { ...EMPTY_COMPANY_MEMORY };
}

/** Jours et heures de travail, lus dans la Mémoire (vides tant que le dirigeant ne les a pas donnés). */
export async function getWorkTime(tx: Tx): Promise<WorkTime> {
  const m = await readMemory(tx);
  return { workDays: [...m.workDays], workHours: m.workHours };
}

/** Jours et heures écrits dans la Mémoire par le dirigeant (le reste de la Mémoire est gardé tel quel). */
export async function putWorkTime(tx: Tx, w: WorkTime, by: { userId: string; now: Date }): Promise<WorkTime> {
  const data = companyMemorySchema.parse({ ...(await readMemory(tx)), workDays: w.workDays, workHours: w.workHours });
  await tx
    .insert(companyMemory)
    .values({ organizationId: orgId, data, updatedBy: by.userId, updatedAt: by.now })
    .onConflictDoUpdate({ target: companyMemory.organizationId, set: { data, updatedBy: by.userId, updatedAt: by.now } });
  return getWorkTime(tx);
}

// ---------------------------------------------------------------- Missions de la semaine

export interface PlanningMissionRow {
  id: string;
  title: string;
  clientName: string | null;
  status: string;
  scheduledOn: string;
  startsAt: Date | null;
  durationMinutes: number | null;
  endsOn: string | null;
}

/** Missions non annulées, datées, qui recoupent [from, to] (dates locales), avec le nom du client. */
export async function planningMissions(tx: Tx, from: string, to: string): Promise<PlanningMissionRow[]> {
  const rows = await tx
    .select({
      id: missions.id,
      title: missions.title,
      clientName: clients.name,
      status: missions.status,
      scheduledOn: missions.scheduledOn,
      startsAt: missions.startsAt,
      durationMinutes: missions.durationMinutes,
      endsOn: missions.endsOn,
    })
    .from(missions)
    .leftJoin(clients, eq(clients.id, missions.clientId))
    .where(and(sql`${missions.status} <> 'ANNULEE'`, sql`${missions.scheduledOn} IS NOT NULL`, sql`${missions.scheduledOn} <= ${to}::date`, sql`coalesce(${missions.endsOn}, ${missions.scheduledOn}) >= ${from}::date`))
    .orderBy(asc(missions.scheduledOn), asc(missions.startsAt))
    .limit(2000);
  return rows.map((r) => ({ ...r, scheduledOn: r.scheduledOn! }));
}
