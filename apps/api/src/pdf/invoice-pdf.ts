import { PDFDocument, StandardFonts } from "@cantoo/pdf-lib";
import { formatBasisPoints, formatCents, formatIsoDate, type FrozenInvoice, type OperationNature } from "@timbak/shared";
import { A4, M, MUTED, Writer, footers, groupSiret, linesTable, paragraphs, setMetadata, totalsBlock, wrap, type Fonts, type TotalRow } from "./layout.js";

/*
 * PDF d'une facture ou d'un avoir (T2.3, conception §9). Même module et même bibliothèque que le devis ; mentions
 * choisies par `invoiceMentions` et figées à l'émission. Reproductible : date du document = date d'émission.
 */

const NATURE: Readonly<Record<OperationNature, string>> = { BIENS: "Biens", SERVICES: "Services", BIENS_ET_SERVICES: "Biens et services" };
const groupSiren = (s: string) => `${s.slice(0, 3)} ${s.slice(3, 6)} ${s.slice(6, 9)}`;

function header(w: Writer, f: FrozenInvoice): void {
  const c = f.company;
  const m = f.mentions;
  const avoir = f.kind === "AVOIR";
  let y = w.y + 14;
  for (const l of wrap(`${c.legalName}${m.individualTag ? ` ${m.individualTag}` : ""}`, w.f.bold, 14, 300)) {
    w.text(l, M, y, { size: 14, bold: true });
    y += 17;
  }
  const lines = [
    c.addressLine1,
    c.addressLine2,
    `${c.postalCode} ${c.city}`,
    c.siret ? `SIRET ${groupSiret(c.siret)}` : null,
    c.legalFormLabel,
    m.capital,
    m.registration,
    c.vatNumber ? `N° de TVA : ${c.vatNumber}` : null,
  ].filter((l): l is string => !!l);
  for (const l of lines.flatMap((t) => wrap(t, w.f.regular, 9.5, 300))) {
    w.text(l, M, y, { size: 9.5, color: MUTED });
    y += 12.5;
  }
  const xr = A4.w - M;
  w.text(avoir ? "AVOIR" : "FACTURE", xr, w.y + 18, { size: 20, bold: true, align: "right" });
  w.text(`${avoir ? "Avoir" : "Facture"} n° ${f.number}`, xr, w.y + 38, { size: 11, bold: true, align: "right" });
  w.text(`Date : ${formatIsoDate(f.issuedOn)}`, xr, w.y + 53, { size: 10, align: "right" });
  w.text(`Date de la vente ou des travaux : ${formatIsoDate(f.operationDate)}`, xr, w.y + 66, { size: 10, align: "right" });
  let ry = w.y + 79;
  if (!avoir) {
    w.text(`À payer avant le : ${formatIsoDate(f.dueOn)}`, xr, ry, { size: 10, bold: true, align: "right" });
    ry += 13;
  }
  w.y = Math.max(y, ry) + 14;
  if (f.credited) {
    w.text(`Se rapporte à la facture ${f.credited.number} du ${formatIsoDate(f.credited.issuedOn)}`, M, w.y + 10, { size: 10, bold: true });
    w.y += 20;
  }

  // Client à droite ; lieu, bon de commande, devis et nature de l'opération à gauche.
  const cl = f.client;
  const clientLines = [
    cl.addressLine1,
    cl.addressLine2,
    [cl.postalCode, cl.city].filter(Boolean).join(" ") || null,
    cl.siren ? `SIREN ${groupSiren(cl.siren)}` : null,
    cl.email,
    cl.phone,
  ].filter((l): l is string => !!l);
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
  const left = (title: string, body: string[]) => {
    w.text(title, M, sy, { size: 9, color: MUTED });
    sy += 14;
    for (const l of body.flatMap((t) => wrap(t, w.f.regular, 9.5, bx - M - 20))) {
      w.text(l, M, sy, { size: 9.5 });
      sy += 12.5;
    }
    sy += 4;
  };
  if (f.site) left("Lieu de livraison ou d'intervention", f.site.split("\n"));
  const refs = [f.purchaseOrder ? `Bon de commande : ${f.purchaseOrder}` : null, f.quoteNumber ? `Devis : ${f.quoteNumber}` : null, `Nature de l'opération : ${NATURE[f.operationNature]}`].filter((l): l is string => !!l);
  left("Références", refs);
  w.y = Math.max(cy, sy) + 12;
}

function totals(w: Writer, f: FrozenInvoice): void {
  const sign = f.kind === "AVOIR" ? "-" : "";
  const money = (c: number) => `${sign}${formatCents(c)}`;
  const rows: TotalRow[] = [{ label: "Total HT", value: money(f.totalHtCents) }];
  if (f.chargesVat) {
    for (const r of f.byRate) rows.push({ label: `TVA ${formatBasisPoints(r.vatBp)} sur ${formatCents(r.baseCents)}`, value: money(r.vatCents) });
    rows.push({ label: "Total TVA", value: money(f.totalVatCents) });
  }
  rows.push({ label: "Total TTC", value: money(f.totalTtcCents), bold: true });
  if (f.kind === "FACTURE") rows.push({ label: "Net à payer", value: money(f.totalTtcCents), bold: true });
  totalsBlock(w, rows, f.mentions.franchise);
}

function conditions(w: Writer, f: FrozenInvoice): void {
  const m = f.mentions;
  const texts: string[] = [];
  if (f.kind === "FACTURE") {
    texts.push(f.paymentDays === 0 ? `Paiement à réception, au plus tard le ${formatIsoDate(f.dueOn)}.` : `Paiement à ${f.paymentDays} jours, au plus tard le ${formatIsoDate(f.dueOn)}.`);
    texts.push(m.discount, m.latePenalty);
    if (m.lateIndemnity) texts.push(m.lateIndemnity);
    if (m.vatOnDebits) texts.push(m.vatOnDebits);
    if (m.approvedCenter) texts.push(m.approvedCenter);
  }
  if (m.conformityGuarantee) texts.push(m.conformityGuarantee);
  if (m.insurance) texts.push(m.insurance);
  if (f.note) {
    const lines = f.note.split("\n").filter((t) => t.trim());
    if (f.kind === "AVOIR" && lines.length) texts.push(`Motif : ${lines[0]}`, ...lines.slice(1));
    else texts.push(...lines);
  }
  paragraphs(w, texts);
}

/** PDF d'une facture ou d'un avoir émis : identité, client, lignes, totaux par taux et toutes les mentions. */
export async function buildInvoicePdf(f: FrozenInvoice): Promise<Uint8Array> {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const label = f.kind === "AVOIR" ? "Avoir" : "Facture";
  setMetadata(doc, `${label} ${f.number}`, f.company.legalName, new Date(`${f.issuedOn}T00:00:00Z`));
  const fonts: Fonts = { regular: await doc.embedFont(StandardFonts.Helvetica), bold: await doc.embedFont(StandardFonts.HelveticaBold) };
  const w = new Writer(doc, fonts);
  w.newPage();
  header(w, f);
  linesTable(w, f.lines, f.chargesVat, f.kind === "AVOIR" ? "-" : "");
  totals(w, f);
  conditions(w, f);
  footers(w, `${f.company.legalName} · ${label} n° ${f.number}`);
  return doc.save({ useObjectStreams: false });
}
