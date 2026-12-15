import { PDFArray, PDFDict, PDFDocument, PDFName, StandardFonts, degrees, type PDFFont, type PDFImage, type PDFPage } from "@cantoo/pdf-lib";
import {
  BLOCK_BASE,
  EXTERNAL_DOC_LIMITS,
  STAMP_SIZE,
  formatIsoDate,
  pdfSafeText,
  placementBox,
  stampLayout,
  type ImportRefusal,
  type PageGeometry,
  type PlacedBox,
  type Placement,
  type StampIdentity,
} from "@timbak/shared";
import { INK, STAMP_INK } from "./layout.js";

/*
 * Signature libre d'un PDF venu d'ailleurs (T3.3 étape 1, ADR-016, ADR-041). Seul module qui lit et réécrit ces PDF :
 * le fichier n'est jamais exécuté (lecture par la bibliothèque seulement), chiffré ou dynamique = refusé, jamais contourné.
 * Niveau 3 : appelé seulement par la route de signature, après le clic du dirigeant.
 */

export type InspectResult = { ok: true; pageCount: number; hasPriorSignature: boolean } | { ok: false; reason: ImportRefusal };

const MAGIC = Buffer.from("%PDF-", "latin1");

/** Un champ de signature déjà rempli (contrat signé par l'autre partie) ? Parcourt l'arbre des champs. */
function hasFilledSignature(doc: PDFDocument): boolean {
  const acro = doc.catalog.lookupMaybe(PDFName.of("AcroForm"), PDFDict);
  const fields = acro?.lookupMaybe(PDFName.of("Fields"), PDFArray);
  if (!fields) return false;
  const seen = new Set<PDFDict>();
  const visit = (arr: PDFArray, depth: number): boolean => {
    if (depth > 20) return false;
    for (let i = 0; i < arr.size(); i++) {
      const f = arr.lookupMaybe(i, PDFDict);
      if (!f || seen.has(f)) continue;
      seen.add(f);
      if (f.get(PDFName.of("FT")) === PDFName.of("Sig") && f.get(PDFName.of("V")) !== undefined) return true;
      const kids = f.lookupMaybe(PDFName.of("Kids"), PDFArray);
      if (kids && visit(kids, depth + 1)) return true;
    }
    return false;
  };
  return visit(fields, 0);
}

/** Contrôle à l'import : format, taille, pages, protection, formulaire dynamique, signature déjà présente. */
export async function inspectExternalPdf(bytes: Uint8Array): Promise<InspectResult> {
  if (bytes.length > EXTERNAL_DOC_LIMITS.maxBytes) return { ok: false, reason: "TROP_GROS" };
  if (bytes.length < MAGIC.length || !Buffer.from(bytes.subarray(0, MAGIC.length)).equals(MAGIC)) return { ok: false, reason: "PAS_UN_PDF" };
  let doc: PDFDocument;
  let pageCount: number;
  try {
    doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: true, preserveXFA: true });
    pageCount = doc.getPageCount();
    if (doc.isEncrypted) return { ok: false, reason: "PDF_PROTEGE" };
    if (pageCount < 1) return { ok: false, reason: "PDF_ILLISIBLE" };
    if (pageCount > EXTERNAL_DOC_LIMITS.maxPages) return { ok: false, reason: "TROP_DE_PAGES" };
    // Chaque page doit pouvoir être lue (zone visible, rotation) : sinon la pose serait faite à l'aveugle.
    for (const p of doc.getPages()) pageGeometry(p);
    if (doc.getForm().hasXFA()) return { ok: false, reason: "FORMULAIRE_DYNAMIQUE" };
    return { ok: true, pageCount, hasPriorSignature: hasFilledSignature(doc) };
  } catch {
    // Un PDF chiffré dont les objets sont rangés en flux ne se lit pas en mode strict : le dire « protégé », pas « abîmé ».
    try {
      const lenient = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: false });
      if (lenient.isEncrypted) return { ok: false, reason: "PDF_PROTEGE" };
    } catch {
      // illisible pour de bon
    }
    return { ok: false, reason: "PDF_ILLISIBLE" };
  }
}

/** Zone visible (CropBox bornée par la MediaBox, repli MediaBox) et rotation d'affichage, comme à l'écran. */
export function pageGeometry(page: PDFPage): PageGeometry {
  const m = page.getMediaBox();
  const c = page.getCropBox();
  const x0 = Math.max(m.x, c.x);
  const y0 = Math.max(m.y, c.y);
  const x1 = Math.min(m.x + m.width, c.x + c.width);
  const y1 = Math.min(m.y + m.height, c.y + c.height);
  const box = x1 > x0 && y1 > y0 ? { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } : { x: m.x, y: m.y, width: m.width, height: m.height };
  if (!(box.width > 0 && box.height > 0)) throw new Error("page sans dimension");
  const a = ((Math.round(page.getRotation().angle) % 360) + 360) % 360;
  const rotation = a === 90 || a === 180 || a === 270 ? a : 0;
  return { box, rotation };
}

interface Ink {
  page: PDFPage;
  b: PlacedBox;
  k: number;
  fonts: { regular: PDFFont; bold: PDFFont };
}

/** Point local du bloc (lx vers la droite à l'écran, ly vers le haut) → point du PDF. */
function pt(i: Ink, lx: number, ly: number): { x: number; y: number } {
  const t = (i.b.rotation * Math.PI) / 180;
  const c = Math.round(Math.cos(t));
  const s = Math.round(Math.sin(t));
  return { x: i.b.origin.x + lx * c - ly * s, y: i.b.origin.y + lx * s + ly * c };
}

function drawSignature(i: Ink, img: PDFImage, maxW: number, maxH: number): void {
  const sc = Math.min(maxW / img.width, maxH / img.height);
  i.page.drawImage(img, { ...pt(i, 0, 0), width: img.width * sc, height: img.height * sc, rotate: degrees(i.b.rotation) });
}

/** Tampon tracé avec la mise en page partagée (même rendu que sur les devis), coin haut-gauche local (sx, stop), échelle s. */
function drawStamp(i: Ink, identity: StampIdentity, sx: number, stop: number, s: number): void {
  const measure = (t: string, size: number, bold: boolean) => (bold ? i.fonts.bold : i.fonts.regular).widthOfTextAtSize(pdfSafeText(t), size);
  const layout = stampLayout(identity, measure);
  const { inset, radius, stroke } = STAMP_SIZE;
  i.page.drawRectangle({
    ...pt(i, sx + inset * s, stop - (layout.height - inset) * s),
    width: (layout.width - 2 * inset) * s,
    height: (layout.height - 2 * inset) * s,
    rx: radius * s,
    ry: radius * s,
    borderColor: STAMP_INK,
    borderWidth: stroke * s,
    rotate: degrees(i.b.rotation),
  });
  for (const r of layout.rows) {
    const font = r.bold ? i.fonts.bold : i.fonts.regular;
    const t = pdfSafeText(r.text);
    const natural = font.widthOfTextAtSize(t, r.size);
    const size = r.fitWidth && natural > r.fitWidth ? (r.size * r.fitWidth) / natural : r.size;
    const width = font.widthOfTextAtSize(t, size);
    i.page.drawText(t, { ...pt(i, sx + r.x * s - (width * s) / 2, stop - r.y * s), size: size * s, font, color: STAMP_INK, rotate: degrees(i.b.rotation) });
  }
}

export interface SignExternalInput {
  pdf: Uint8Array;
  placements: readonly Placement[];
  signaturePng: Uint8Array;
  stamp: StampIdentity;
  /** Date de signature AAAA-MM-JJ, au fuseau du territoire. */
  signedOn: string;
}

/**
 * Aplatit les champs remplis puis pose chaque bloc (bloc complet : date, signature, tampon ; paraphe : signature seule).
 * Un PDF chiffré ou illisible lève une erreur (le contrôle d'import l'a déjà refusé). Mêmes entrées → mêmes octets.
 */
export async function signExternalPdf(input: SignExternalInput): Promise<Uint8Array> {
  const doc = await PDFDocument.load(input.pdf, { updateMetadata: false, throwOnInvalidObject: true });
  const form = doc.getForm();
  if (form.getFields().length > 0) form.flatten();
  const fonts = { regular: await doc.embedFont(StandardFonts.Helvetica), bold: await doc.embedFont(StandardFonts.HelveticaBold) };
  const img = await doc.embedPng(input.signaturePng);
  const date = pdfSafeText(`Signé le ${formatIsoDate(input.signedOn)}`);
  const pageCount = doc.getPageCount();
  for (const p of input.placements) {
    if (p.page < 1 || p.page > pageCount) throw new Error("page hors du document");
    const page = doc.getPage(p.page - 1);
    const b = placementBox(pageGeometry(page), p);
    const k = b.width / BLOCK_BASE[p.kind].width;
    const i: Ink = { page, b, k, fonts };
    if (p.kind === "PARAPHE") {
      drawSignature(i, img, b.width, b.height);
      continue;
    }
    page.drawText(date, { ...pt(i, 0, b.height - 9 * k), size: 8 * k, font: fonts.regular, color: INK, rotate: degrees(b.rotation) });
    const area = 76 * k;
    drawSignature(i, img, 100 * k, area);
    const layout = stampLayout(input.stamp, (t, size, bold) => (bold ? fonts.bold : fonts.regular).widthOfTextAtSize(pdfSafeText(t), size));
    const ss = Math.min((124 * k) / layout.width, area / layout.height);
    drawStamp(i, input.stamp, 106 * k, area - (area - layout.height * ss) / 2, ss);
  }
  return doc.save({ useObjectStreams: false });
}
