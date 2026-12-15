export const FIELD_REPORT_KINDS = ["PHOTO", "VOCAL"] as const;
export type FieldReportKind = (typeof FIELD_REPORT_KINDS)[number];

export interface ReportSummaryItem {
  id: string;
  kind: FieldReportKind;
  capturedAt: string;
  durationMs: number | null;
  receivedAt: string;
  purged: boolean;
}

/**
 * « Envoyé aujourd'hui » en détail, les jours d'avant en nombre. `dayOf` donne le jour (AAAA-MM-JJ) d'une heure de
 * prise : date du téléphone pour le salarié, fuseau du territoire pour le dirigeant.
 */
export function summarizeReports<T extends ReportSummaryItem>(
  reports: readonly T[],
  today: string,
  dayOf: (iso: string) => string,
): { today: T[]; earlier: { photos: number; vocals: number } } {
  const out = { today: [] as T[], earlier: { photos: 0, vocals: 0 } };
  for (const r of reports) {
    if (dayOf(r.capturedAt) === today) out.today.push(r);
    else if (r.kind === "PHOTO") out.earlier.photos += 1;
    else out.earlier.vocals += 1;
  }
  return out;
}
