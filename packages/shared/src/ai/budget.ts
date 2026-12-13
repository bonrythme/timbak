import { z } from "zod";
import { centimesSchema } from "../money.js";

/** Budget mensuel de l'assistant par entreprise (T1.3, ADR-011). Calculs entiers uniquement. */
export const BASE_CAP_CENTIMES = 300;
export const PER_FIELD_USER_CENTIMES = 100;
export const ALERT_BP = 8000;
export const CAP_BP = 10000;

export const BUDGET_STATES = ["NORMAL", "ALERTE", "DEPASSE"] as const;
export type BudgetState = (typeof BUDGET_STATES)[number];
export interface BudgetStatus {
  usedCentimes: number;
  capCentimes: number;
  percentBp: number;
  state: BudgetState;
}

export function monthlyCapCentimes(activeFieldUsers: number): number {
  if (!Number.isSafeInteger(activeFieldUsers) || activeFieldUsers < 0) throw new Error("Nombre de salariés invalide.");
  return BASE_CAP_CENTIMES + PER_FIELD_USER_CENTIMES * activeFieldUsers;
}

export function budgetStatus(input: { usedMillicentimes: number; capCentimes: number }): BudgetStatus {
  const capMc = input.capCentimes * 1000;
  const percentBp = capMc > 0 ? Math.floor((input.usedMillicentimes * CAP_BP) / capMc) : CAP_BP;
  const state: BudgetState = percentBp >= CAP_BP ? "DEPASSE" : percentBp >= ALERT_BP ? "ALERTE" : "NORMAL";
  return { usedCentimes: Math.ceil(input.usedMillicentimes / 1000), capCentimes: input.capCentimes, percentBp, state };
}

/** À 100 %, seules les tâches facultatives (briefings…) s'arrêtent ; l'essentiel n'est jamais bloqué. */
export function mayRun(state: BudgetState, essential: boolean): boolean {
  return essential || state !== "DEPASSE";
}

const PARIS = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" });
function parisParts(d: Date): { y: number; m: number; day: number; hour: number } {
  const p = Object.fromEntries(PARIS.formatToParts(d).map((x) => [x.type, x.value]));
  return { y: Number(p["year"]), m: Number(p["month"]), day: Number(p["day"]), hour: Number(p["hour"]) };
}

/** « 2026-12 » : le mois civil à Paris. */
export function monthKey(now: Date): string {
  const { y, m } = parisParts(now);
  return `${y}-${String(m).padStart(2, "0")}`;
}

/** Instant (UTC) de minuit le 1er du mois courant, heure de Paris. */
export function monthStart(now: Date): Date {
  const { y, m } = parisParts(now);
  for (const offsetHours of [1, 2]) {
    const t = new Date(Date.UTC(y, m - 1, 1) - offsetHours * 3_600_000);
    const p = parisParts(t);
    if (p.day === 1 && p.hour === 0 && p.m === m) return t;
  }
  throw new Error("monthStart : fuseau de Paris inattendu.");
}

/** Ce que voit le dirigeant (jamais un salarié : route réservée au dirigeant). */
export const aiBudgetDtoSchema = z
  .object({
    state: z.enum(BUDGET_STATES),
    percentBp: z.number().int().min(0),
    usedCentimes: centimesSchema.min(0),
    capCentimes: centimesSchema.min(0),
    month: z.string().regex(/^\d{4}-\d{2}$/),
  })
  .strict();
export type AiBudgetDto = z.infer<typeof aiBudgetDtoSchema>;
