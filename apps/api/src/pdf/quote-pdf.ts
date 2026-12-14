import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage, type PDFPage } from "@cantoo/pdf-lib";
import {
  STAMP_FONT,
  STAMP_SIZE,
  UNIT_LABELS,
  formatBasisPoints,
  formatCents,
  formatIsoDate,
  formatQtyNumber,
  pdfSafeText,
  stampLayout,
  franchiseMention,
  type FrozenQuote,
  type StampIdentity,
} from "@timbak/shared";

/*
 * Seul module qui fabrique un PDF (CLAUDE.md §8 : un point d'entrée par outil). Le reste du code ne connaît pas
 * la bibliothèque (@cantoo/pdf-lib, choisie par Nicolas le 13/12/2026). Polices standard Helvetica : rien à
 * incorporer, rendu identique dans tout lecteur (police du tampon figée en T2.2).
 * Le PDF est reproductible : mêmes données → mêmes octets (date du document = date de signature).
 */

const A4 = { w: 595.28, h: 841.89 };
const M = 40; // marge
const INK = rgb(0.12, 0.12, 0.14);
const MUTED = rgb(0.38, 0.38, 0.42);
const LINE = rgb(0.8, 0.8, 0.83);
const STAMP_INK = rgb(0x1f / 255, 0x3a / 255, 0x8a / 255);
const SIGN_BLOCK_H = 150;
const FOOTER_H = 24;

if (STAMP_FONT !== "Helvetica") throw new Error("La police du tampon doit être une police standard Helvetica.");

const groupSiret = (s: string) => `${s.slice(0, 3)} ${s.slice(3, 6)} ${s.slice(6, 9)} ${s.slice(9)}`;

interface Fonts {
  regular: PDFFont;
  bold: PDFFont;
}

/** Coupe un texte en lignes qui tiennent dans `width` (mots entiers ; un mot trop long est coupé). */
function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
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

class Writer {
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

function header(w: Writer, q: FrozenQuote): void {
  const c = q.company;
  const name = `${c.legalName}${c.isIndividual ? " EI" : ""}`;
  let y = w.y + 14;
  for (const l of wrap(name, w.f.bold, 14, 300)) {
    w.text(l, M, y, { size: 14, bold: true });
    y += 17;
  }
  const lines = [c.addressLine1, c.addressLine2, `${c.postalCode} ${c.city}`, c.siret ? `SIRET ${groupSiret(c.siret)}` : null, c.legalFormLabel].filter((l): l is string => !!l);
  // Chaque ligne est coupée : un texte long ne déborde jamais sur le bloc « DEVIS » ni hors de la page.
  for (const l of lines.flatMap((t) => wrap(t, w.f.regular, 9.5, 300))) {
    w.text(l, M, y, { size: 9.5, color: MUTED });
    y += 12.5;
  }
  const xr = A4.w - M;
  w.text("DEVIS", xr, w.y + 18, { size: 20, bold: true, align: "right" });
  w.text(`Devis n° ${q.number}`, xr, w.y + 38, { size: 11, bold: true, align: "right" });
  w.text(`Date : ${formatIsoDate(q.signedOn)}`, xr, w.y + 53, { size: 10, align: "right" });
  w.text(`Valable jusqu'au : ${formatIsoDate(q.validUntil)}`, xr, w.y + 66, { size: 10, align: "right" });
  w.y = Math.max(y, w.y + 72) + 14;

  // Bloc client à droite, lieu d'intervention à gauche.
  const cl = q.client;
  const clientLines = [cl.addressLine1, cl.addressLine2, [cl.postalCode, cl.city].filter(Boolean).join(" ") || null, cl.email, cl.phone].filter((l): l is string => !!l);
  const bx = A4.w / 2 + 10;
  let cy = w.y + 12;
  w.text("Client", bx, cy, { size: 9, color: MUTED });
  cy += 14;
  for (const l of wrap(cl.name, w.f.bold, 11, A4.w - M - bx)) {
    w.text(l, bx, cy, { size: 11, bold: true });
    cy += 14;
  }
  for (const l of clientLines.flatMap((t) => wrap(t, w.f.regular, 9.5, A4.w - M - bx))) {
    w.text(l, bx, cy, { size: 9.5 });
    cy += 12.5;
  }
  let sy = w.y + 12;
  if (q.site) {
    w.text("Lieu d'intervention", M, sy, { size: 9, color: MUTED });
    sy += 14;
    // Rien n'est tronqué : un PDF signé est figé, il doit tout montrer (300 caractères au plus à la saisie).
    for (const l of q.site.split("\n").flatMap((t) => wrap(t, w.f.regular, 9.5, bx - M - 20))) {
      w.text(l, M, sy, { size: 9.5 });
      sy += 12.5;
    }
  }
  w.y = Math.max(cy, sy) + 12;
}

interface Col {
  key: "label" | "qty" | "unit" | "price" | "vat" | "total";
  title: string;
  width: number;
  align: "left" | "right";
}

function columns(chargesVat: boolean): Col[] {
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

function tableHeader(w: Writer, cols: Col[]): void {
  let x = M;
  const y = w.y + 12;
  for (const c of cols) {
    w.text(c.title, c.align === "right" ? x + c.width - 4 : x + 4, y, { size: 9, bold: true, color: MUTED, align: c.align });
    x += c.width;
  }
  w.rule(w.y + 18);
  w.y += 22;
}

function table(w: Writer, q: FrozenQuote): void {
  const cols = columns(q.chargesVat);
  const labelCol = cols[0]!;
  tableHeader(w, cols);
  for (const l of q.lines) {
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
      total: formatCents(l.lineTotalCents),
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

function totals(w: Writer, q: FrozenQuote): void {
  const rows: { label: string; value: string; bold?: boolean }[] = [{ label: "Total HT", value: formatCents(q.totalHtCents) }];
  if (q.chargesVat) {
    for (const r of q.byRate) rows.push({ label: `TVA ${formatBasisPoints(r.vatBp)} sur ${formatCents(r.baseCents)}`, value: formatCents(r.vatCents) });
    rows.push({ label: "Total TVA", value: formatCents(q.totalVatCents) });
  }
  rows.push({ label: "Total TTC", value: formatCents(q.totalTtcCents), bold: true });
  if (q.depositBp !== null && q.depositCents !== null) rows.push({ label: `Acompte (${formatBasisPoints(q.depositBp)})`, value: formatCents(q.depositCents) });
  w.ensure(rows.length * 15 + (q.chargesVat ? 0 : 16) + 6);
  const xl = A4.w - M - 230;
  const xr = A4.w - M - 4;
  for (const r of rows) {
    w.text(r.label, xl, w.y + 11, { size: r.bold ? 11 : 10, bold: r.bold });
    w.text(r.value, xr, w.y + 11, { size: r.bold ? 11 : 10, bold: r.bold, align: "right" });
    w.y += 15;
  }
  if (!q.chargesVat) {
    w.text(franchiseMention(q.signedOn, q.territory), xr, w.y + 11, { size: 9.5, align: "right" });
    w.y += 16;
  }
  w.y += 10;
}

function conditions(w: Writer, q: FrozenQuote): void {
  const c = q.company;
  const paragraphs: string[] = [];
  if (c.paymentTerms) paragraphs.push(`Conditions de paiement : ${c.paymentTerms}`);
  paragraphs.push(c.freeQuote ? "Devis gratuit." : "Devis payant.");
  if (c.insurerName || c.insurancePolicy || c.insuranceArea) {
    paragraphs.push(
      `Assurance professionnelle : ${[c.insurerName, c.insurancePolicy ? `contrat n° ${c.insurancePolicy}` : null, c.insuranceArea ? `zone couverte : ${c.insuranceArea}` : null].filter(Boolean).join(", ")}.`,
    );
  }
  // Les retours à la ligne de la note sont gardés, comme à l'écran.
  if (q.note) paragraphs.push(...q.note.split("\n").filter((t) => t.trim()));
  for (const p of paragraphs) {
    for (const l of wrap(p, w.f.regular, 9.5, A4.w - 2 * M)) {
      w.ensure(13);
      w.text(l, M, w.y + 10, { size: 9.5 });
      w.y += 13;
    }
    w.y += 3;
  }
  w.y += 8;
}

/** Tampon tracé à partir de la mise en page partagée, à l'échelle `s`, coin haut-gauche (x, top). */
function drawStamp(w: Writer, identity: StampIdentity, x: number, top: number, s: number): void {
  const layout = stampLayout(identity, (t, size, bold) => (bold ? w.f.bold : w.f.regular).widthOfTextAtSize(pdfSafeText(t), size));
  const { inset, radius, stroke } = STAMP_SIZE;
  w.page.drawRectangle({
    x: x + inset * s,
    y: A4.h - top - (layout.height - inset) * s,
    width: (layout.width - 2 * inset) * s,
    height: (layout.height - 2 * inset) * s,
    rx: radius * s,
    ry: radius * s,
    borderColor: STAMP_INK,
    borderWidth: stroke * s,
  });
  for (const r of layout.rows) {
    const font = r.bold ? w.f.bold : w.f.regular;
    const t = pdfSafeText(r.text);
    // Une ligne trop large est réduite pour tenir dans le cadre (même règle que l'aperçu).
    const natural = font.widthOfTextAtSize(t, r.size);
    const size = r.fitWidth && natural > r.fitWidth ? (r.size * r.fitWidth) / natural : r.size;
    const width = font.widthOfTextAtSize(t, size);
    w.page.drawText(t, { x: x + (r.x * s - (width * s) / 2), y: A4.h - top - r.y * s, size: size * s, font, color: STAMP_INK });
  }
}

function signatureBlock(w: Writer, q: FrozenQuote, signature: PDFImage): void {
  w.ensure(SIGN_BLOCK_H);
  const top = w.y;
  const colW = (A4.w - 2 * M - 20) / 2;
  const left = M;
  const right = M + colW + 20;
  w.text("L'entreprise", left, top + 12, { size: 10, bold: true });
  w.text(`Signé le ${formatIsoDate(q.signedOn)}`, left, top + 26, { size: 9.5, color: MUTED });
  // Signature : tenue dans 105 × 60, proportions gardées ; tampon à sa droite, sans chevauchement.
  const scale = Math.min(105 / signature.width, 60 / signature.height);
  const sw = signature.width * scale;
  const sh = signature.height * scale;
  w.page.drawImage(signature, { x: left, y: A4.h - top - 34 - sh, width: sw, height: sh });
  const c = q.company;
  drawStamp(w, { legalName: c.legalName, addressLine1: c.addressLine1, addressLine2: c.addressLine2, postalCode: c.postalCode, city: c.city, siret: c.siret }, left + colW - 0.38 * STAMP_SIZE.width, top + 40, 0.38);

  w.text("Le client — Bon pour accord", right, top + 12, { size: 10, bold: true });
  w.text("Date et signature, précédées de la mention « Bon pour accord » :", right, top + 26, { size: 8.5, color: MUTED });
  w.page.drawRectangle({ x: right, y: A4.h - top - SIGN_BLOCK_H + 10, width: colW, height: SIGN_BLOCK_H - 46, borderColor: LINE, borderWidth: 0.8 });
  w.y = top + SIGN_BLOCK_H;
}

function footers(w: Writer, q: FrozenQuote): void {
  const n = w.pages.length;
  w.pages.forEach((p, i) => {
    w.page = p;
    w.text(`${q.company.legalName} · Devis n° ${q.number}`, M, A4.h - M + 6, { size: 8, color: MUTED });
    w.text(`Page ${i + 1}/${n}`, A4.w - M, A4.h - M + 6, { size: 8, color: MUTED, align: "right" });
  });
}

/** PDF du devis signé : identité, client, lignes, totaux par taux, mentions, signature et tampon du dirigeant. */
export async function buildQuotePdf(q: FrozenQuote, signaturePng: Uint8Array): Promise<Uint8Array> {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const signedAt = new Date(q.signedAtIso);
  doc.setTitle(pdfSafeText(`Devis ${q.number}`));
  doc.setAuthor(pdfSafeText(q.company.legalName));
  doc.setProducer("Timbak");
  doc.setCreator("Timbak");
  doc.setCreationDate(signedAt);
  doc.setModificationDate(signedAt);
  const f: Fonts = { regular: await doc.embedFont(StandardFonts.Helvetica), bold: await doc.embedFont(StandardFonts.HelveticaBold) };
  const signature = await doc.embedPng(signaturePng);
  const w = new Writer(doc, f);
  w.newPage();
  header(w, q);
  table(w, q);
  totals(w, q);
  conditions(w, q);
  signatureBlock(w, q, signature);
  footers(w, q);
  return doc.save({ useObjectStreams: false });
}
