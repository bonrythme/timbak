import { addDays } from "../dates/local-date.js";

/*
 * T2.6 (ADR-036) — périodes d'analyse : un mois ou un trimestre civil, dates `AAAA-MM-JJ` déjà au fuseau du territoire.
 */
export type PeriodKind = "MOIS" | "TRIMESTRE";
export interface AnalyticsPeriod {
  kind: PeriodKind;
  start: string;
  end: string;
}

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;
const pad = (n: number) => String(n).padStart(2, "0");
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const ym = (d: string): [number, number] => [Number(d.slice(0, 4)), Number(d.slice(5, 7))];
/** Premier jour du mois `y`/`m` (m peut déborder). */
function monthStart(y: number, m: number): [number, number] {
  const t = y * 12 + (m - 1);
  return [Math.floor(t / 12), (t % 12) + 1];
}
function monthPeriod(y: number, m: number): AnalyticsPeriod {
  const [yy, mm] = monthStart(y, m);
  return { kind: "MOIS", start: `${yy}-${pad(mm)}-01`, end: `${yy}-${pad(mm)}-${pad(lastDay(yy, mm))}` };
}
function quarterPeriod(y: number, firstMonth: number): AnalyticsPeriod {
  const [yy, mm] = monthStart(y, firstMonth);
  const [ey, em] = monthStart(yy, mm + 2);
  return { kind: "TRIMESTRE", start: `${yy}-${pad(mm)}-01`, end: `${ey}-${pad(em)}-${pad(lastDay(ey, em))}` };
}

/** Un mois entier ou un trimestre civil entier, sinon null. */
export function parsePeriod(from: string, to: string): AnalyticsPeriod | null {
  const a = ISO.exec(from);
  if (!a || !ISO.test(to)) return null;
  const y = Number(a[1]);
  const m = Number(a[2]);
  if (m < 1 || m > 12 || a[3] !== "01") return null;
  const month = monthPeriod(y, m);
  if (month.end === to) return month;
  if ((m - 1) % 3 === 0) {
    const q = quarterPeriod(y, m);
    if (q.end === to) return q;
  }
  return null;
}

export function inProgress(p: AnalyticsPeriod, today: string): boolean {
  return p.start <= today && today <= p.end;
}

const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/** Période d'avant ; en cours, seulement le même nombre de jours (borné à la fin de la période d'avant). */
export function comparisonPeriod(p: AnalyticsPeriod, today: string): AnalyticsPeriod {
  const [y, m] = ym(p.start);
  const prev = p.kind === "MOIS" ? monthPeriod(y, m - 1) : quarterPeriod(y, m - 3);
  if (!inProgress(p, today)) return prev;
  const end = addDays(prev.start, daysBetween(p.start, today));
  return { ...prev, end: end < prev.end ? end : prev.end };
}

/** Les `n` mois civils qui finissent par le mois de `end`, du plus ancien au plus récent. */
export function monthsEnding(end: string, n: number): AnalyticsPeriod[] {
  const [y, m] = ym(end);
  return Array.from({ length: n }, (_, i) => monthPeriod(y, m - (n - 1) + i));
}

/** Les `n` mois civils entiers qui précèdent le début de la période. */
export function previousMonths(p: AnalyticsPeriod, n: number): AnalyticsPeriod[] {
  const [y, m] = ym(p.start);
  return monthsEnding(monthPeriod(y, m - 1).end, n);
}

export function sameMonthLastYear(p: AnalyticsPeriod): AnalyticsPeriod {
  const [y, m] = ym(p.start);
  return monthPeriod(y - 1, m);
}

export const within = (date: string, p: Pick<AnalyticsPeriod, "start" | "end">) => p.start <= date && date <= p.end;
