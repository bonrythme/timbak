import { PDFDocument, StandardFonts } from "@cantoo/pdf-lib";
import { formatBasisPoints, formatCents, formatIsoDate, type FrozenInvoice, type OperationNature } from "@timbak/shared";
import { A4, M, MUTED, Writer, footers, groupSiret, linesTable, paragraphs, setMetadata, totalsBlock, wrap, type Fonts, type TotalRow } from "./layout.js";

/*
 * PDF d'une facture ou d'un avoir (T2.3, conception §9). Même module et même bibliothèque que le devis ; mentions
 * choisies par `invoiceMentions` et figées à l'émission. Reproductible : date du document = date d'émission.
 */

const NATURE: Readonly<Record<OperationNature, string>> = { BIENS: "Biens", SERVICES: "Services", BIENS_ET_SERVICES: "Biens et services" };
const groupSiren = (s: string) => `${s.slice(0, 3)} ${s.slice(3, 6)} ${s.slice(6, 9)}`;
const isBalance = (f: FrozenInvoice) => (f.deductions?.length ?? 0) > 0;
/** Nom du document : « Facture », « Facture d'acompte », « Facture de solde » ou « Avoir ». */
function docLabel(f: FrozenInvoice): string {
  if (f.kind === "AVOIR") return "Avoir";
  if (f.kind === "ACOMPTE") return "Facture d'acompte";
  return isBalance(f) ? "Facture de solde" : "Facture";
}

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
  w.text(docLabel(f).toUpperCase(), xr, w.y + 18, { size: 20, bold: true, align: "right" });
  w.text(`${docLabel(f)} n° ${f.number}`, xr, w.y + 38, { size: 11, bold: true, align: "right" });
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

/** Facture de solde : total des travaux, tableau des acomptes déduits, puis le reste à payer par taux. */
function balanceTotals(w: Writer, f: FrozenInvoice): void {
  const works = f.works!;
  const rows: TotalRow[] = [{ label: "Total HT des travaux", value: formatCents(works.totalHtCents) }];
  if (f.chargesVat) for (const r of works.byRate) rows.push({ label: `TVA ${formatBasisPoints(r.vatBp)} sur ${formatCents(r.baseCents)}`, value: formatCents(r.vatCents) });
  rows.push({ label: "Total TTC des travaux", value: formatCents(works.totalTtcCents), bold: true });
  totalsBlock(w, rows, null);

  // Tableau des acomptes déduits : numéro, date, HT, TVA, TTC (en moins).
  const deds = f.deductions!;
  const x = { num: M, date: M + 150, ht: A4.w - M - 190, vat: A4.w - M - 100, ttc: A4.w - M - 4 };
  w.ensure(30 + deds.length * 15);
  w.text("Acomptes déduits", M, w.y + 11, { size: 11, bold: true });
  w.y += 17;
  const head = (t: string, xx: number, align: "left" | "right") => w.text(t, xx, w.y + 10, { size: 9, color: MUTED, align });
  head("Facture d'acompte", x.num, "left");
  head("Date", x.date, "left");
  head("HT", x.ht, "right");
  if (f.chargesVat) head("TVA", x.vat, "right");
  head("TTC", x.ttc, "right");
  w.y += 14;
  w.rule(w.y);
  for (const d of deds) {
    w.ensure(15);
    w.text(d.number, x.num, w.y + 11, { size: 10 });
    w.text(formatIsoDate(d.issuedOn), x.date, w.y + 11, { size: 10 });
    w.text(formatCents(d.totalHtCents), x.ht, w.y + 11, { size: 10, align: "right" });
    if (f.chargesVat) w.text(formatCents(d.totalVatCents), x.vat, w.y + 11, { size: 10, align: "right" });
    w.text(`-${formatCents(d.totalTtcCents)}`, x.ttc, w.y + 11, { size: 10, align: "right" });
    w.y += 15;
  }
  w.y += 10;

  const rest: TotalRow[] = [{ label: "Reste à payer HT", value: formatCents(f.totalHtCents) }];
  if (f.chargesVat) for (const r of f.byRate) rest.push({ label: `TVA ${formatBasisPoints(r.vatBp)} sur ${formatCents(r.baseCents)}`, value: formatCents(r.vatCents) });
  rest.push({ label: "Reste à payer TTC", value: formatCents(f.totalTtcCents), bold: true });
  totalsBlock(w, rest, f.mentions.franchise);
}

function totals(w: Writer, f: FrozenInvoice): void {
  if (f.kind === "FACTURE" && isBalance(f) && f.works) return balanceTotals(w, f);
  const sign = f.kind === "AVOIR" ? "-" : "";
  const money = (c: number) => `${sign}${formatCents(c)}`;
  const rows: TotalRow[] = [{ label: "Total HT", value: money(f.totalHtCents) }];
  if (f.chargesVat) {
    for (const r of f.byRate) rows.push({ label: `TVA ${formatBasisPoints(r.vatBp)} sur ${formatCents(r.baseCents)}`, value: money(r.vatCents) });
    rows.push({ label: "Total TVA", value: money(f.totalVatCents) });
  }
  rows.push({ label: "Total TTC", value: money(f.totalTtcCents), bold: true });
  if (f.kind !== "AVOIR") rows.push({ label: "Net à payer", value: money(f.totalTtcCents), bold: true });
  totalsBlock(w, rows, f.mentions.franchise);
}

function conditions(w: Writer, f: FrozenInvoice): void {
  const m = f.mentions;
  const texts: string[] = [];
  if (f.coveredByDeposits) texts.push(`Part déjà réglée par les acomptes, non remboursée par cet avoir : ${formatCents(f.coveredByDeposits.totalTtcCents)} TTC.`);
  if (f.kind !== "AVOIR") {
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
  const label = docLabel(f);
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
