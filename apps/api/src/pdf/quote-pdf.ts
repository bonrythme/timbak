import { PDFDocument, StandardFonts, type PDFImage } from "@cantoo/pdf-lib";
import {
  STAMP_FONT,
  STAMP_SIZE,
  formatBasisPoints,
  formatCents,
  formatIsoDate,
  pdfSafeText,
  stampLayout,
  franchiseMention,
  type FrozenQuote,
  type StampIdentity,
} from "@timbak/shared";
import { A4, LINE, M, MUTED, SIGN_BLOCK_H, STAMP_INK, Writer, footers, groupSiret, linesTable, paragraphs, setMetadata, totalsBlock, wrap, type Fonts, type TotalRow } from "./layout.js";

if (STAMP_FONT !== "Helvetica") throw new Error("La police du tampon doit être une police standard Helvetica.");

/*
 * Seul module qui fabrique un PDF (CLAUDE.md §8 : un point d'entrée par outil). Le reste du code ne connaît pas
 * la bibliothèque (@cantoo/pdf-lib, choisie par Nicolas le 13/12/2026). Polices standard Helvetica : rien à
 * incorporer, rendu identique dans tout lecteur (police du tampon figée en T2.2).
 * Le PDF est reproductible : mêmes données → mêmes octets (date du document = date de signature).
 */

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

function table(w: Writer, q: FrozenQuote): void {
  linesTable(w, q.lines, q.chargesVat);
}



function totals(w: Writer, q: FrozenQuote): void {
  const rows: TotalRow[] = [{ label: "Total HT", value: formatCents(q.totalHtCents) }];
  if (q.chargesVat) {
    for (const r of q.byRate) rows.push({ label: `TVA ${formatBasisPoints(r.vatBp)} sur ${formatCents(r.baseCents)}`, value: formatCents(r.vatCents) });
    rows.push({ label: "Total TVA", value: formatCents(q.totalVatCents) });
  }
  rows.push({ label: "Total TTC", value: formatCents(q.totalTtcCents), bold: true });
  if (q.depositBp !== null && q.depositCents !== null) rows.push({ label: `Acompte (${formatBasisPoints(q.depositBp)})`, value: formatCents(q.depositCents) });
  totalsBlock(w, rows, q.chargesVat ? null : franchiseMention(q.signedOn, q.territory));
}

function conditions(w: Writer, q: FrozenQuote): void {
  const c = q.company;
  const texts: string[] = [];
  if (c.paymentTerms) texts.push(`Conditions de paiement : ${c.paymentTerms}`);
  texts.push(c.freeQuote ? "Devis gratuit." : "Devis payant.");
  if (c.insurerName || c.insurancePolicy || c.insuranceArea) {
    texts.push(
      `Assurance professionnelle : ${[c.insurerName, c.insurancePolicy ? `contrat n° ${c.insurancePolicy}` : null, c.insuranceArea ? `zone couverte : ${c.insuranceArea}` : null].filter(Boolean).join(", ")}.`,
    );
  }
  // Les retours à la ligne de la note sont gardés, comme à l'écran.
  if (q.note) texts.push(...q.note.split("\n").filter((t) => t.trim()));
  paragraphs(w, texts);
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


/** PDF du devis signé : identité, client, lignes, totaux par taux, mentions, signature et tampon du dirigeant. */
export async function buildQuotePdf(q: FrozenQuote, signaturePng: Uint8Array): Promise<Uint8Array> {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const signedAt = new Date(q.signedAtIso);
  setMetadata(doc, `Devis ${q.number}`, q.company.legalName, signedAt);
  const f: Fonts = { regular: await doc.embedFont(StandardFonts.Helvetica), bold: await doc.embedFont(StandardFonts.HelveticaBold) };
  const signature = await doc.embedPng(signaturePng);
  const w = new Writer(doc, f);
  w.newPage();
  header(w, q);
  table(w, q);
  totals(w, q);
  conditions(w, q);
  signatureBlock(w, q, signature);
  footers(w, `${q.company.legalName} · Devis n° ${q.number}`);
  return doc.save({ useObjectStreams: false });
}
