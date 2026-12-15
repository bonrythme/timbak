import { PDFDocument, StandardFonts } from "@cantoo/pdf-lib";
import { formatIsoDate, localDate, type Territory } from "@timbak/shared";
import type { ZipSummaryRow } from "../folders/zip-plan.js";
import { A4, M, MUTED, Writer, footers, groupSiret, setMetadata, wrap, type Fonts } from "./layout.js";

/*
 * Récapitulatif joint à l'export ZIP d'un dossier administratif (T3.3 PR 2b, tâche 11, ADR-042) : pièces demandées,
 * état, nombre de fichiers, date du dernier dépôt (date locale du territoire), avis automatique. Aucun montant.
 */
export interface FolderSummaryInput {
  company: { legalName: string; siret: string | null };
  title: string;
  clientName: string;
  territory: Territory;
  at: Date;
  rows: readonly ZipSummaryRow[];
}

export const SUMMARY_NOTE = "Simple avis automatique : c'est vous qui décidez.";

export async function folderSummaryPdf(i: FolderSummaryInput): Promise<Uint8Array> {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const title = `Dossier administratif — ${i.title}`;
  setMetadata(doc, title, i.company.legalName, i.at);
  const fonts: Fonts = { regular: await doc.embedFont(StandardFonts.Helvetica), bold: await doc.embedFont(StandardFonts.HelveticaBold) };
  const w = new Writer(doc, fonts);
  const day = (d: Date) => formatIsoDate(localDate(d, i.territory));
  const width = A4.w - 2 * M;
  w.newPage();
  for (const t of wrap(title, fonts.bold, 16, width)) {
    w.text(t, M, w.y + 16, { size: 16, bold: true });
    w.y += 22;
  }
  w.y += 4;
  w.text(i.company.legalName, M, w.y + 11, { size: 10.5 });
  w.y += 14;
  if (i.company.siret) {
    w.text(`SIRET ${groupSiret(i.company.siret)}`, M, w.y + 11, { size: 10, color: MUTED });
    w.y += 14;
  }
  w.text(`Client : ${i.clientName}`, M, w.y + 11, { size: 10.5 });
  w.y += 14;
  w.text(`Récapitulatif du ${day(i.at)}`, M, w.y + 11, { size: 10, color: MUTED });
  w.y += 24;

  const cols = [{ h: "Pièce", w: width * 0.38 }, { h: "État", w: width * 0.18 }, { h: "Fichiers", w: width * 0.1 }, { h: "Dernier dépôt", w: width * 0.16 }, { h: "Avis", w: width * 0.18 }];
  const head = () => {
    let x = M;
    for (const c of cols) {
      w.text(c.h, x + 4, w.y + 10, { size: 8.5, bold: true, color: MUTED });
      x += c.w;
    }
    w.rule(w.y + 15);
    w.y += 18;
  };
  head();
  for (const r of i.rows) {
    const cells = [r.label, r.status, String(r.files), r.lastReceivedAt ? day(r.lastReceivedAt) : "—", r.verdict ?? "—"].map((c, k) => wrap(c, fonts.regular, 9, cols[k]!.w - 8));
    const extra = r.erased ? 1 : 0;
    const h = (Math.max(...cells.map((c) => c.length)) + extra) * 11 + 5;
    w.ensure(h, head);
    let x = M;
    cells.forEach((lines, k) => {
      lines.forEach((t, j) => w.text(t, x + 4, w.y + 9 + j * 11, { size: 9 }));
      x += cols[k]!.w;
    });
    if (r.erased) w.text("Un fichier a été effacé par vous.", M + 4, w.y + 9 + Math.max(...cells.map((c) => c.length)) * 11, { size: 8.5, color: MUTED });
    w.y += h;
    w.rule(w.y - 2);
  }
  w.y += 12;
  w.ensure(30);
  w.text(SUMMARY_NOTE, M, w.y + 10, { size: 9, color: MUTED });
  footers(w, `${i.company.legalName} · ${title}`);
  return doc.save({ useObjectStreams: false });
}
