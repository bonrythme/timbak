import { PDFDocument, StandardFonts } from "@cantoo/pdf-lib";
import { formatIsoDate, localDate, type ExportPeriod, type Territory } from "@timbak/shared";
import { csvCell, plain } from "./analytics-export.js";
import { A4, M, MUTED, Writer, footers, groupSiret, setMetadata, wrap, type Fonts } from "./layout.js";

/*
 * « Pour mon comptable » (Classeur, ADR-043) : tableurs des ventes et des achats (même format que les exports existants :
 * « ; », virgule décimale, BOM, protection contre les formules), et lisez-moi PDF placé en tête du ZIP.
 */
const MONTHS = ["Janvier", "Février", "Mars", "Avril", "Mai", "Juin", "Juillet", "Août", "Septembre", "Octobre", "Novembre", "Décembre"];
export const exportPeriodLabel = (p: ExportPeriod) => (p.kind === "MOIS" ? `${MONTHS[Number(p.month.slice(5, 7)) - 1]} ${p.month.slice(0, 4)}` : `Année ${p.year}`);

interface Head {
  company: { legalName: string; siret: string | null };
  period: ExportPeriod;
}
const head = (title: string, h: Head) => [`${title};${exportPeriodLabel(h.period)}`, `Entreprise;${csvCell(h.company.legalName)}`, ...(h.company.siret ? [`SIRET;${h.company.siret}`] : []), ""];
const finish = (out: string[]) => `﻿${out.join("\r\n")}\r\n`;
const KIND: Record<string, string> = { FACTURE: "Facture", ACOMPTE: "Acompte", AVOIR: "Avoir" };

export interface SaleRow {
  number: string;
  kind: "FACTURE" | "ACOMPTE" | "AVOIR";
  issuedOn: string;
  clientName: string;
  htCents: number;
  vatCents: number;
  ttcCents: number;
  hasFile: boolean;
}
export function salesCsv(h: Head, rows: readonly SaleRow[]): string {
  const out = head("Ventes", h);
  out.push("Numéro;Type;Date;Client;HT;TVA;TTC;Fichier joint");
  for (const r of rows) {
    const s = r.kind === "AVOIR" ? -1 : 1;
    out.push([csvCell(r.number), KIND[r.kind], formatIsoDate(r.issuedOn), csvCell(r.clientName), plain(s * r.htCents), plain(s * r.vatCents), plain(s * r.ttcCents), r.hasFile ? "Oui" : "Non"].join(";"));
  }
  return finish(out);
}

export interface PurchaseRow {
  date: string;
  dateIsReception: boolean;
  supplier: string;
  number: string | null;
  isCreditNote: boolean;
  currency: string | null;
  htCents: number | null;
  vatCents: number | null;
  ttcCents: number | null;
  hasFile: boolean;
}
export function purchasesCsv(h: Head, rows: readonly PurchaseRow[]): string {
  const out = head("Achats", h);
  out.push("Date;Date de réception utilisée;Fournisseur;Numéro;Type;HT;TVA;TTC;Autre monnaie;Fichier joint");
  for (const r of rows) {
    const s = r.isCreditNote ? -1 : 1;
    const euro = (r.currency ?? "EUR") === "EUR";
    const amt = (c: number | null) => (euro && c !== null ? plain(s * c) : "");
    // ADR-032 : un montant dans une autre monnaie n'est jamais présenté comme des euros.
    const other = !euro && r.ttcCents !== null ? `${plain(s * r.ttcCents)} ${csvCell(r.currency!)}` : "";
    out.push([formatIsoDate(r.date), r.dateIsReception ? "Oui" : "Non", csvCell(r.supplier), csvCell(r.number ?? ""), r.isCreditNote ? "Avoir" : "Facture", amt(r.htCents), amt(r.vatCents), amt(r.ttcCents), other, r.hasFile ? "Oui" : "Non"].join(";"));
  }
  return finish(out);
}

export interface ReadmeInput {
  company: { legalName: string; siret: string | null };
  period: ExportPeriod;
  at: Date;
  territory: Territory;
  counts: { sales: number; salesWithFile: number; purchases: number; purchasesWithFile: number; folders: number | null };
  /** Documents joints à la racine : « Livre des recettes 2026 », « Analyse d'activité 2026-T1 »… */
  reports: string[];
  /** Points à vérifier : pièce modifiée depuis son émission (non jointe), facture reçue sans fichier… */
  issues: string[];
}

export async function accountantReadmePdf(i: ReadmeInput): Promise<Uint8Array> {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const title = `Pour votre comptable — ${exportPeriodLabel(i.period)}`;
  setMetadata(doc, title, i.company.legalName, i.at);
  const fonts: Fonts = { regular: await doc.embedFont(StandardFonts.Helvetica), bold: await doc.embedFont(StandardFonts.HelveticaBold) };
  const w = new Writer(doc, fonts);
  const width = A4.w - 2 * M;
  const para = (t: string, o: { size?: number; bold?: boolean; muted?: boolean; gap?: number } = {}) => {
    const size = o.size ?? 10.5;
    for (const line of wrap(t, o.bold ? fonts.bold : fonts.regular, size, width)) {
      w.ensure(size + 4);
      w.text(line, M, w.y + size, { size, ...(o.bold ? { bold: true } : {}), ...(o.muted ? { color: MUTED } : {}) });
      w.y += size + 4;
    }
    w.y += o.gap ?? 2;
  };
  w.newPage();
  para(title, { size: 16, bold: true, gap: 6 });
  para(i.company.legalName);
  if (i.company.siret) para(`SIRET ${groupSiret(i.company.siret)}`, { muted: true });
  para(`Préparé le ${formatIsoDate(localDate(i.at, i.territory))} avec Timbak.`, { muted: true, gap: 14 });

  para("Ce que contient ce fichier", { bold: true, size: 12, gap: 4 });
  const plural = (n: number, one: string, many: string) => `${n} ${n > 1 ? many : one}`;
  para(`Ventes : ${plural(i.counts.sales, "pièce", "pièces")} (factures, acomptes et avoirs émis sur la période, date d'émission)${i.counts.salesWithFile === i.counts.sales ? "" : `, dont ${i.counts.salesWithFile} avec leur fichier`}, avec le tableau Ventes.csv.`);
  para(`Achats : ${plural(i.counts.purchases, "facture reçue", "factures reçues")} (date de la facture, sinon date de réception), dont ${i.counts.purchasesWithFile} avec leur fichier, avec le tableau Achats.csv.`);
  for (const r of i.reports) para(`${r}.`);
  para(i.counts.folders === null ? "Dossiers administratifs : non joints." : `Dossiers administratifs : ${i.counts.folders} joints.`);
  para("Les brouillons, les devis et les documents signés ne sont pas inclus. Les fichiers sont joints tels qu'ils ont été gardés.", { muted: true, gap: 14 });

  if (i.issues.length > 0) {
    para("Points à vérifier", { bold: true, size: 12, gap: 4 });
    for (const t of i.issues) para(`• ${t}`);
  }
  footers(w, `${i.company.legalName} · ${title}`);
  return doc.save({ useObjectStreams: false });
}
