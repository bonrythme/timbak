import { rgb, type PDFDocument, type PDFFont, type PDFPage } from "@cantoo/pdf-lib";
import { UNIT_LABELS, formatBasisPoints, formatCents, formatQtyNumber, pdfSafeText, type StockUnit } from "@timbak/shared";

/*
 * Mise en page commune aux PDF du devis et de la facture (module unique `apps/api/src/pdf`) : page A4, textes coupés
 * en lignes (jamais tronqués), tableau des lignes, totaux, paragraphes, pieds de page « Page i/n ».
 */

export const A4 = { w: 595.28, h: 841.89 };
export const M = 40; // marge
export const INK = rgb(0.12, 0.12, 0.14);
export const MUTED = rgb(0.38, 0.38, 0.42);
export const LINE = rgb(0.8, 0.8, 0.83);
export const STAMP_INK = rgb(0x1f / 255, 0x3a / 255, 0x8a / 255);
export const SIGN_BLOCK_H = 150;
export const FOOTER_H = 24;

export const groupSiret = (s: string) => `${s.slice(0, 3)} ${s.slice(3, 6)} ${s.slice(6, 9)} ${s.slice(9)}`;

export interface Fonts {
  regular: PDFFont;
  bold: PDFFont;
}

/** Coupe un texte en lignes qui tiennent dans `width` (mots entiers ; un mot trop long est coupé). */
export function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const words = pdfSafeText(text).split(" ").filter(Boolean);
  const lines: string[] = [];
  let cur = "";
  const fits = (s: string) => font.widthOfTextAtSize(s, size) <= width;
  for (let w of words) {
    while (!fits(w)) {
      let cut = w.length - 1;
      while (cut > 1 && !fits(w.slice(0, cut))) cut--;
      if (cur) {
        lines.push(cur);
        cur = "";
      }
      lines.push(w.slice(0, cut));
      w = w.slice(cut);
    }
    const next = cur ? `${cur} ${w}` : w;
    if (fits(next)) cur = next;
    else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  return lines.length ? lines : [""];
}

export class Writer {
  pages: PDFPage[] = [];
  page!: PDFPage;
  /** Position courante, depuis le haut de la page. */
  y = 0;
  constructor(
    private doc: PDFDocument,
    readonly f: Fonts,
  ) {}

  newPage(): void {
    this.page = this.doc.addPage([A4.w, A4.h]);
    this.pages.push(this.page);
    this.y = M;
  }
  /** Texte dont `y` est la ligne de base depuis le haut. */
  text(s: string, x: number, y: number, o: { size?: number; bold?: boolean | undefined; color?: ReturnType<typeof rgb>; align?: "left" | "right" | "center" } = {}): void {
    const size = o.size ?? 10;
    const font = o.bold ? this.f.bold : this.f.regular;
    const t = pdfSafeText(s);
    const w = font.widthOfTextAtSize(t, size);
    const dx = o.align === "right" ? -w : o.align === "center" ? -w / 2 : 0;
    this.page.drawText(t, { x: x + dx, y: A4.h - y, size, font, color: o.color ?? INK });
  }
  rule(y: number, x1 = M, x2 = A4.w - M): void {
    this.page.drawLine({ start: { x: x1, y: A4.h - y }, end: { x: x2, y: A4.h - y }, thickness: 0.6, color: LINE });
  }
  /** Garantit `h` points libres avant le pied de page, sinon nouvelle page. */
  ensure(h: number, onNewPage?: () => void): void {
    if (this.y + h > A4.h - M - FOOTER_H) {
      this.newPage();
      onNewPage?.();
    }
  }
}

export interface Col {
  key: "label" | "qty" | "unit" | "price" | "vat" | "total";
  title: string;
  width: number;
  align: "left" | "right";
}

export function columns(chargesVat: boolean): Col[] {
  const fixed: Col[] = [
    { key: "qty", title: "Qté", width: 46, align: "right" },
    { key: "unit", title: "Unité", width: 52, align: "left" },
    { key: "price", title: "Prix HT", width: 70, align: "right" },
    ...(chargesVat ? [{ key: "vat", title: "TVA", width: 46, align: "right" } as Col] : []),
    { key: "total", title: "Total HT", width: 78, align: "right" },
  ];
  const used = fixed.reduce((s, c) => s + c.width, 0);
  return [{ key: "label", title: "Désignation", width: A4.w - 2 * M - used, align: "left" }, ...fixed];
}

export function tableHeader(w: Writer, cols: Col[]): void {
  let x = M;
  const y = w.y + 12;
  for (const c of cols) {
    w.text(c.title, c.align === "right" ? x + c.width - 4 : x + 4, y, { size: 9, bold: true, color: MUTED, align: c.align });
    x += c.width;
  }
  w.rule(w.y + 18);
  w.y += 22;
}

export interface TableLine {
  label: string;
  unit: StockUnit;
  qtyMilli: number;
  unitPriceCents: number;
  vatBp: number;
  lineTotalCents: number;
}

/** Tableau des lignes ; l'en-tête est répété en haut de chaque nouvelle page. `sign` : « - » devant les totaux d'un avoir. */
export function linesTable(w: Writer, lines: readonly TableLine[], chargesVat: boolean, sign = ""): void {
  const cols = columns(chargesVat);
  const labelCol = cols[0]!;
  tableHeader(w, cols);
  for (const l of lines) {
    const labelLines = wrap(l.label, w.f.regular, 9.5, labelCol.width - 8);
    const h = labelLines.length * 12 + 6;
    w.ensure(h, () => tableHeader(w, cols));
    const unit = l.qtyMilli >= 2000 ? UNIT_LABELS[l.unit].plural : UNIT_LABELS[l.unit].singular;
    const values: Record<Col["key"], string> = {
      label: "",
      qty: formatQtyNumber(l.qtyMilli),
      unit,
      price: formatCents(l.unitPriceCents),
      vat: formatBasisPoints(l.vatBp),
      total: `${sign}${formatCents(l.lineTotalCents)}`,
    };
    let x = M;
    for (const c of cols) {
      if (c.key === "label") labelLines.forEach((t, i) => w.text(t, x + 4, w.y + 10 + i * 12, { size: 9.5 }));
      else w.text(values[c.key], c.align === "right" ? x + c.width - 4 : x + 4, w.y + 10, { size: 9.5, align: c.align });
      x += c.width;
    }
    w.y += h;
    w.rule(w.y - 2);
  }
  w.y += 8;
}

export interface TotalRow {
  label: string;
  value: string;
  bold?: boolean;
}

/** Bloc des totaux, aligné à droite ; `footnote` (mention de franchise) dessous. */
export function totalsBlock(w: Writer, rows: readonly TotalRow[], footnote: string | null): void {
  w.ensure(rows.length * 15 + (footnote ? 16 : 0) + 6);
  const xl = A4.w - M - 230;
  const xr = A4.w - M - 4;
  for (const r of rows) {
    w.text(r.label, xl, w.y + 11, { size: r.bold ? 11 : 10, bold: r.bold });
    w.text(r.value, xr, w.y + 11, { size: r.bold ? 11 : 10, bold: r.bold, align: "right" });
    w.y += 15;
  }
  if (footnote) {
    w.text(footnote, xr, w.y + 11, { size: 9.5, align: "right" });
    w.y += 16;
  }
  w.y += 10;
}

/** Paragraphes pleine largeur, coupés en lignes, avec saut de page au besoin. */
export function paragraphs(w: Writer, texts: readonly string[]): void {
  for (const p of texts) {
    for (const l of wrap(p, w.f.regular, 9.5, A4.w - 2 * M)) {
      w.ensure(13);
      w.text(l, M, w.y + 10, { size: 9.5 });
      w.y += 13;
    }
    w.y += 3;
  }
  w.y += 8;
}

/** Pied de chaque page : rappel du document à gauche, « Page i/n » à droite. */
export function footers(w: Writer, left: string): void {
  const n = w.pages.length;
  w.pages.forEach((p, i) => {
    w.page = p;
    w.text(left, M, A4.h - M + 6, { size: 8, color: MUTED });
    w.text(`Page ${i + 1}/${n}`, A4.w - M, A4.h - M + 6, { size: 8, color: MUTED, align: "right" });
  });
}

/** Document vide, reproductible : métadonnées fixes, dates = date du document. */
export function setMetadata(doc: PDFDocument, title: string, author: string, at: Date): void {
  doc.setTitle(pdfSafeText(title));
  doc.setAuthor(pdfSafeText(author));
  doc.setProducer("Timbak");
  doc.setCreator("Timbak");
  doc.setCreationDate(at);
  doc.setModificationDate(at);
}
