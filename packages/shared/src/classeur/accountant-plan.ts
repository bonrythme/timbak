import { safeZipName, uniqueZipNames, zipPath } from "../zip/names.js";

/*
 * « Pour mon comptable » (Classeur, ADR-043) : période et plan du ZIP, logique pure. Les pièces arrivent déjà triées et
 * vérifiées (empreinte, fichier présent) : le plan ne fait que nommer et ordonner.
 */
export type ExportPeriod = { kind: "MOIS"; month: string } | { kind: "ANNEE"; year: number };

const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;
const YEAR = /^\d{4}$/;

export function parseExportPeriod(q: { month?: string | undefined; year?: string | undefined }): ExportPeriod | null {
  if ((q.month === undefined) === (q.year === undefined)) return null;
  if (q.month !== undefined) return MONTH.test(q.month) && Number(q.month.slice(0, 4)) >= 2000 ? { kind: "MOIS", month: q.month } : null;
  return YEAR.test(q.year!) && Number(q.year) >= 2000 && Number(q.year) <= 2999 ? { kind: "ANNEE", year: Number(q.year) } : null;
}

const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const pad = (n: number) => String(n).padStart(2, "0");

/** Bornes de la période, en dates locales du territoire (comparées aux dates d'émission, de facture, d'encaissement). */
export function exportPeriodRange(p: ExportPeriod): { start: string; end: string } {
  if (p.kind === "ANNEE") return { start: `${p.year}-01-01`, end: `${p.year}-12-31` };
  const [y, m] = [Number(p.month.slice(0, 4)), Number(p.month.slice(5, 7))];
  return { start: `${p.month}-01`, end: `${p.month}-${pad(lastDay(y, m))}` };
}

/** Périodes des analyses et des frais déjà exportables (mois ou trimestre, T2.6) : le mois, ou les 4 trimestres. */
export function reportKeys(p: ExportPeriod): { key: string; from: string; to: string }[] {
  if (p.kind === "MOIS") return [{ key: p.month, ...((r) => ({ from: r.start, to: r.end }))(exportPeriodRange(p)) }];
  return [1, 2, 3, 4].map((q) => {
    const m = (q - 1) * 3 + 1;
    return { key: `${p.year}-T${q}`, from: `${p.year}-${pad(m)}-01`, to: `${p.year}-${pad(m + 2)}-${pad(lastDay(p.year, m + 2))}` };
  });
}

export type ReportKind = "VENTES_CSV" | "ACHATS_CSV" | "FRAIS_CSV" | "ANALYSE_PDF" | "ANALYSE_CSV" | "LIVRE_PDF" | "LIVRE_CSV";
export type FileExt = "pdf" | "xml" | "jpg" | "png" | "bin";

export interface AccountantFacts {
  sales: { id: string; number: string; size: number; einvoice: { id: string; size: number; ext: FileExt } | null }[];
  purchases: { id: string; date: string; supplier: string; supplierNumber: string | null; file: { id: string; size: number; ext: FileExt } | null; readable: { id: string; size: number } | null }[];
  reports: { kind: ReportKind; key: string; size: number }[];
  /** Fichiers d'un dossier déjà nommés comme dans « Télécharger le dossier » (`folderZipPlan`). */
  folders: { id: string; title: string; clientName: string | null; files: { id: string; name: string; size: number }[] }[];
}

export type ZipSource =
  | { kind: "README" }
  | { kind: "INVOICE_PDF" | "EINVOICE_FILE" | "RECEIVED_FILE" | "RECEIVED_READABLE" | "FOLDER_FILE"; id: string }
  | { kind: "REPORT"; report: ReportKind; key: string };

export interface ZipPlanEntry {
  path: string;
  source: ZipSource;
  size: number;
}

const REPORT_NAME: Record<ReportKind, (key: string) => string> = {
  VENTES_CSV: () => "Ventes/Ventes.csv",
  ACHATS_CSV: () => "Achats/Achats.csv",
  FRAIS_CSV: (k) => `Achats/Frais ${k}.csv`,
  ANALYSE_PDF: (k) => `Analyse d'activité ${k}.pdf`,
  ANALYSE_CSV: (k) => `Analyse d'activité ${k}.csv`,
  LIVRE_PDF: (k) => `Livre des recettes ${k}.pdf`,
  LIVRE_CSV: (k) => `Livre des recettes ${k}.csv`,
};
const ORDER: ReportKind[] = ["FRAIS_CSV", "ANALYSE_PDF", "ANALYSE_CSV", "LIVRE_PDF", "LIVRE_CSV"];

/** Noms uniques dans un même dossier de l'archive, dans l'ordre donné. */
function inFolder(dir: string, items: { name: string; entry: Omit<ZipPlanEntry, "path"> }[]): ZipPlanEntry[] {
  const names = uniqueZipNames(items.map((i) => safeZipName(i.name)));
  return items.map((i, k) => ({ path: `${dir}/${names[k]}`, ...i.entry }));
}

export function accountantZipPlan(f: AccountantFacts, o: { withFolders: boolean }): ZipPlanEntry[] {
  const out: ZipPlanEntry[] = [{ path: "Lisez-moi.pdf", source: { kind: "README" }, size: 0 }];
  const report = (k: ReportKind) => f.reports.filter((r) => r.kind === k).map((r) => ({ path: REPORT_NAME[k](r.key), source: { kind: "REPORT" as const, report: k, key: r.key }, size: r.size }));

  out.push(
    ...inFolder(
      "Ventes",
      f.sales.flatMap((s) => [
        { name: `${s.number}.pdf`, entry: { source: { kind: "INVOICE_PDF" as const, id: s.id }, size: s.size } },
        ...(s.einvoice ? [{ name: `${s.number} - fichier de la plateforme.${s.einvoice.ext}`, entry: { source: { kind: "EINVOICE_FILE" as const, id: s.einvoice.id }, size: s.einvoice.size } }] : []),
      ]),
    ),
    ...report("VENTES_CSV"),
  );
  out.push(
    ...inFolder(
      "Achats",
      f.purchases.flatMap((p) => {
        const stem = [p.date, p.supplier, ...(p.supplierNumber ? [p.supplierNumber] : [])].join(" - ").replace(/[\\/]+/g, "_");
        return [
          ...(p.file ? [{ name: `${stem}.${p.file.ext}`, entry: { source: { kind: "RECEIVED_FILE" as const, id: p.file.id }, size: p.file.size } }] : []),
          ...(p.readable ? [{ name: `${stem} - lisible.pdf`, entry: { source: { kind: "RECEIVED_READABLE" as const, id: p.readable.id }, size: p.readable.size } }] : []),
        ];
      }),
    ),
    ...report("ACHATS_CSV"),
  );
  for (const k of ORDER) out.push(...report(k));
  if (o.withFolders) {
    const dirs = uniqueZipNames(f.folders.map((d) => safeZipName(d.clientName ? `${d.title} - ${d.clientName}` : d.title)));
    f.folders.forEach((d, i) => {
      out.push(...inFolder(zipPath(["Dossiers", dirs[i]!]), d.files.map((x) => ({ name: x.name, entry: { source: { kind: "FOLDER_FILE" as const, id: x.id }, size: x.size } }))));
    });
  }
  return out;
}

/** Taille exacte de l'archive « stockage » (sans ZIP64) : octets + en-têtes local (30) et central (46) + fin (22). */
export function zipSize(entries: readonly { path: string; size: number }[]): number {
  let n = 22;
  for (const e of entries) {
    const name = new TextEncoder().encode(e.path).length;
    n += e.size + 30 + 46 + 2 * name;
  }
  return n;
}
