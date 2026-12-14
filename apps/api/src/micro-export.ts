import { PDFDocument, StandardFonts } from "@cantoo/pdf-lib";
import { formatCents, formatIsoDate, type LedgerDtoOut, type PaymentMethod } from "@timbak/shared";
import { A4, M, MUTED, Writer, footers, groupSiret, setMetadata, wrap, type Fonts } from "./pdf/layout.js";

/*
 * Exports du livre des recettes (T2.4, ADR-030) : tableur (CSV pour Excel ou LibreOffice, séparateur « ; ») et PDF
 * (même moteur de mise en page que les devis et factures). Une ligne par écriture, dans l'ordre des dates ; une
 * annulation reste une ligne négative ; totaux par trimestre et de l'année.
 */

export interface ExportCompany {
  legalName: string;
  siret: string | null;
}

type Row = LedgerDtoOut["rows"][number];

const METHOD: Record<PaymentMethod, string> = { VIREMENT: "Virement", CHEQUE: "Chèque", ESPECES: "Espèces", CARTE: "Carte", AUTRE: "Autre" };
const QUARTER = ["1er trimestre", "2e trimestre", "3e trimestre", "4e trimestre"];
const quarterOf = (date: string) => Math.floor((Number(date.slice(5, 7)) - 1) / 3);

/** Pièce justificative telle qu'elle s'affiche dans le livre. */
export function pieceLabel(r: Row): string {
  const base = r.invoiceNumber ?? (r.source === "RECETTE" ? "Recette sans facture" : (r.reference ?? ""));
  const what = r.source === "REMBOURSEMENT" ? `Remboursement ${base}` : r.source === "RECETTE" && r.reference ? `${base} (${r.reference})` : base;
  return r.cancelsId ? `${what} (annulation)` : what;
}

/** Centimes → « 1234,56 » (sans séparateur de milliers ni symbole, pour le tableur). */
const plain = (cents: number) => {
  const a = Math.abs(cents);
  return `${cents < 0 ? "-" : ""}${Math.trunc(a / 100)},${String(a % 100).padStart(2, "0")}`;
};
/** Champ de tableur : jamais une formule, jamais de « ; » ni de retour à la ligne qui casserait la colonne. */
const cell = (s: string) => {
  const t = s.replace(/[\r\n;]+/g, " ");
  const safe = /^[=+\-@\t]/.test(t) ? `'${t}` : t;
  return safe.includes('"') ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export function ledgerCsv(dto: LedgerDtoOut, _company: ExportCompany): string {
  const out = ["Date;Client;Pièce;Mode de règlement;Montant encaissé (€);Montant retenu (€)"];
  for (const r of dto.rows) out.push([formatIsoDate(r.date), cell(r.clientLabel ?? ""), cell(pieceLabel(r)), METHOD[r.method], plain(r.amountCents), plain(r.baseCents)].join(";"));
  out.push("");
  dto.quarters.forEach((q, i) => out.push(`Total ${QUARTER[i]};;;;${plain(q.amountCents)};${plain(q.baseCents)}`));
  out.push(`Total ${dto.year};;;;${plain(dto.total.amountCents)};${plain(dto.total.baseCents)}`);
  return `﻿${out.join("\r\n")}\r\n`;
}

const COLS = [
  { title: "Date", width: 62, align: "left" as const },
  { title: "Client", width: 0, align: "left" as const },
  { title: "Pièce", width: 150, align: "left" as const },
  { title: "Mode", width: 62, align: "left" as const },
  { title: "Montant", width: 82, align: "right" as const },
];
COLS[1]!.width = A4.w - 2 * M - COLS.reduce((t, c) => t + c.width, 0);

function head(w: Writer): void {
  let x = M;
  for (const c of COLS) {
    w.text(c.title, c.align === "right" ? x + c.width - 4 : x + 4, w.y + 12, { size: 9, bold: true, color: MUTED, align: c.align });
    x += c.width;
  }
  w.rule(w.y + 18);
  w.y += 22;
}

function totalLine(w: Writer, label: string, cents: number, bold = false): void {
  w.ensure(18, () => head(w));
  w.text(label, M + 4, w.y + 11, { size: 9.5, bold: true });
  w.text(formatCents(cents), A4.w - M - 4, w.y + 11, { size: 9.5, bold, align: "right" });
  w.y += 18;
}

export async function ledgerPdf(dto: LedgerDtoOut, company: ExportCompany, at: Date): Promise<Uint8Array> {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const title = `Livre des recettes ${dto.year}`;
  setMetadata(doc, title, company.legalName, at);
  const fonts: Fonts = { regular: await doc.embedFont(StandardFonts.Helvetica), bold: await doc.embedFont(StandardFonts.HelveticaBold) };
  const w = new Writer(doc, fonts);
  w.newPage();
  w.text(title, M, w.y + 16, { size: 16, bold: true });
  w.y += 26;
  w.text(company.legalName, M, w.y + 11, { size: 10.5 });
  w.y += 14;
  if (company.siret) {
    w.text(`SIRET ${groupSiret(company.siret)}`, M, w.y + 11, { size: 10, color: MUTED });
    w.y += 14;
  }
  w.text("Montants encaissés, dans l'ordre des dates. Une annulation apparaît en négatif.", M, w.y + 11, { size: 9.5, color: MUTED });
  w.y += 22;
  head(w);
  for (let q = 0; q < 4; q++) {
    const rows = dto.rows.filter((r) => quarterOf(r.date) === q);
    for (const r of rows) {
      const client = wrap(r.clientLabel ?? "", w.f.regular, 9.5, COLS[1]!.width - 8);
      const piece = wrap(pieceLabel(r), w.f.regular, 9.5, COLS[2]!.width - 8);
      const h = Math.max(client.length, piece.length) * 12 + 6;
      w.ensure(h, () => head(w));
      const values = [formatIsoDate(r.date), "", "", METHOD[r.method], formatCents(r.amountCents)];
      let x = M;
      COLS.forEach((c, i) => {
        if (i === 1) client.forEach((t, k) => w.text(t, x + 4, w.y + 10 + k * 12, { size: 9.5 }));
        else if (i === 2) piece.forEach((t, k) => w.text(t, x + 4, w.y + 10 + k * 12, { size: 9.5 }));
        else w.text(values[i]!, c.align === "right" ? x + c.width - 4 : x + 4, w.y + 10, { size: 9.5, align: c.align });
        x += c.width;
      });
      w.y += h;
      w.rule(w.y - 2);
    }
    if (rows.length > 0) totalLine(w, `Total ${QUARTER[q]}`, dto.quarters[q]?.amountCents ?? 0);
  }
  if (dto.rows.length === 0) {
    w.text("Aucune recette cette année.", M + 4, w.y + 11, { size: 9.5, color: MUTED });
    w.y += 18;
  }
  w.y += 6;
  totalLine(w, `Total ${dto.year}`, dto.total.amountCents, true);
  footers(w, `${company.legalName} · ${title}`);
  return doc.save({ useObjectStreams: false });
}
