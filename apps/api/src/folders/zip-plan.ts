import type { FolderDetail } from "@timbak/db";
import { safeZipName, uniqueZipNames } from "../zip/store-zip.js";

/*
 * Contenu de l'export ZIP d'un dossier (T3.3 PR 2b, tâche 11, ADR-042). Pièce acceptée : les fichiers couverts par
 * l'acceptation ; autre pièce : les fichiers reçus encore valables (ni mis de côté, ni effacés). Pièce retirée : rien.
 */
type Piece = FolderDetail["pieces"][number];
const EXT: Record<string, string> = { "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png" };
const STATUS: Record<Piece["status"], string> = {
  A_DEPOSER: "À déposer",
  RECUE: "Reçue, à vérifier",
  A_REFAIRE: "À refaire",
  ACCEPTEE: "Acceptée",
  RETIREE: "Retirée",
};
const VERDICT: Record<string, string> = { OK: "Semble bon", A_VERIFIER: "À vérifier", ILLISIBLE: "Peu lisible" };

export interface ZipPlanFile {
  fileId: string;
  seq: number;
  name: string;
  receivedAt: Date;
}
export interface ZipSummaryRow {
  label: string;
  status: string;
  files: number;
  lastReceivedAt: Date | null;
  verdict: string | null;
  /** Au moins un fichier de la pièce a été effacé par le dirigeant. */
  erased: boolean;
}

const cleanLabel = (label: string) =>
  label
    .split(/[\\/]+/)
    .filter((p) => p.trim() !== "" && p.trim() !== "." && p.trim() !== "..")
    .join("_");

export function folderZipPlan(pieces: readonly Piece[], title = ""): { zipName: string; files: ZipPlanFile[]; summary: ZipSummaryRow[] } {
  const files: ZipPlanFile[] = [];
  const summary: ZipSummaryRow[] = [];
  const names: string[] = [];
  let n = 0;
  for (const p of pieces) {
    if (p.status === "RETIREE") continue;
    n++;
    const kept = p.files.filter((f) =>
      f.purgedAt === null && (p.status === "ACCEPTEE" && p.acceptedThroughSeq !== null ? f.seq <= p.acceptedThroughSeq : f.supersededAt === null),
    );
    const base = safeZipName(`${String(n).padStart(2, "0")} - ${cleanLabel(p.label)}`);
    for (const [k, f] of kept.entries()) {
      names.push(`${base}${k > 0 ? ` (${k + 1})` : ""}.${EXT[f.mime] ?? "bin"}`);
      files.push({ fileId: f.id, seq: f.seq, name: "", receivedAt: f.receivedAt });
    }
    const last = kept.at(-1);
    summary.push({
      label: p.label,
      status: STATUS[p.status],
      files: kept.length,
      lastReceivedAt: kept.reduce<Date | null>((m, f) => (m === null || f.receivedAt > m ? f.receivedAt : m), null),
      verdict: last && last.aiStatus === "FAITE" && last.aiVerdict ? (VERDICT[last.aiVerdict] ?? null) : null,
      erased: p.files.some((f) => f.purgedAt !== null),
    });
  }
  uniqueZipNames(names).forEach((name, i) => (files[i]!.name = name));
  return { zipName: safeZipName(`Dossier - ${cleanLabel(title) || "sans titre"}.zip`), files, summary };
}
