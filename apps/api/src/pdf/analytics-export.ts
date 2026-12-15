import { PDFDocument, StandardFonts } from "@cantoo/pdf-lib";
import { categoryLabel, formatCents, formatIsoDate, formatPercentBp, mulDivRound, type ActivityFigures, type AnalyticsPeriod, type ExpenseRow, type FactDoc } from "@timbak/shared";
import { A4, M, MUTED, Writer, footers, groupSiret, setMetadata, wrap, type Fonts } from "./layout.js";

/*
 * T2.6 étape 1 (ADR-036) — export de l'analyse d'activité pour le comptable : tableur (« ; ») et PDF. Montants figés
 * (totaux des pièces émises, lignes émises) ; ni constats de l'assistant, ni prix d'achat unitaire.
 */

export interface AnalyticsExport {
  company: { legalName: string; siret: string | null };
  figures: ActivityFigures;
  /** Pièces émises de la période. */
  docs: FactDoc[];
  chargesVat: boolean;
}

export const EXPORT_FOOTER = "Analyse de gestion établie par Timbak à partir des factures émises. Ce n'est ni un bilan comptable, ni un conseil fiscal.";
const MONTHS = ["Janvier", "Février", "Mars", "Avril", "Mai", "Juin", "Juillet", "Août", "Septembre", "Octobre", "Novembre", "Décembre"];

export function periodLabel(p: AnalyticsPeriod): string {
  const m = Number(p.start.slice(5, 7));
  const y = p.start.slice(0, 4);
  return p.kind === "MOIS" ? `${MONTHS[m - 1]} ${y}` : `${(m + 2) / 3 === 1 ? "1er" : `${(m + 2) / 3}e`} trimestre ${y}`;
}

type Cell = string | { cents: number } | { bp: number | null };
interface Section {
  title: string;
  header: string[];
  rows: Cell[][];
  empty?: string;
}

const kindLabel = (d: FactDoc) => (d.kind === "AVOIR" ? "Avoir" : d.kind === "ACOMPTE" ? "Acompte" : d.isBalance ? "Solde" : "Facture");
const missingLabel = (r: ActivityFigures["items"]["rows"][number]) =>
  r.missing === "NON_RENSEIGNE" ? "prix d'achat non renseigné" : r.missing === "UNITE_DIFFERENTE" ? "unité différente du catalogue" : r.estimated ? "estimée au prix d'achat actuel" : "";

function sections(e: AnalyticsExport): Section[] {
  const f = e.figures;
  const it = f.items;
  const summary: Cell[][] = [
    ["Ventes HT", { cents: f.sold.htCents }],
    ...(e.chargesVat ? [["Ventes TTC", { cents: f.sold.ttcCents }] as Cell[]] : []),
    ["dont ventes sans facture (HT)", { cents: f.clients.withoutInvoiceHtCents }],
    ["Encaissé (TTC)", { cents: f.cashedTtcCents }],
    ["Marge connue", { cents: it.marginCents }],
    ["Taux de marge", { bp: it.marginRateBp }],
    ["Part des ventes avec un prix d'achat", { bp: it.coverageBp }],
    ["dont estimée au prix d'achat actuel", { bp: it.estimatedBp }],
  ];
  const sold = f.sold.htCents;
  return [
    { title: "Chiffres de la période", header: ["", "Montant"], rows: summary },
    {
      title: "Clients",
      header: ["Client", "Ventes HT", "Part"],
      rows: [
        ...f.clients.rows.map((c) => [c.name, { cents: c.htCents }, { bp: sold > 0 ? mulDivRound(c.htCents, 10_000, sold) : null }] as Cell[]),
        ...(f.clients.others ? [[`Autres (${f.clients.others.count})`, { cents: f.clients.others.htCents }, { bp: null }] as Cell[]] : []),
      ],
      empty: "Aucun client sur cette période.",
    },
    {
      title: "Articles et prestations",
      header: ["Article", "Type", "Ventes HT", "Marge", "Note"],
      rows: it.rows.map((r) => [r.label, r.nature === "BIEN" ? "Bien" : "Prestation", { cents: r.salesCents }, r.marginCents === null ? "" : { cents: r.marginCents }, missingLabel(r)]),
      empty: "Aucun article sur cette période.",
    },
    {
      title: "Devis et encaissement",
      header: ["", "Valeur"],
      rows: [
        ["Devis signés", String(f.quotes.signed)],
        ["Devis acceptés", String(f.quotes.accepted)],
        ["Devis refusés", String(f.quotes.refused)],
        ["Délai moyen d'encaissement", f.collection.avgDays === null ? "—" : `${f.collection.avgDays} jours (${f.collection.count} factures)`],
      ],
    },
    ...expenseSections(f),
    {
      title: "Pièces de la période",
      header: ["Numéro", "Date", "Client", "Type", "HT", "TVA", "TTC"],
      rows: [...e.docs]
        .sort((a, b) => (a.issuedOn === b.issuedOn ? a.number.localeCompare(b.number) : a.issuedOn < b.issuedOn ? -1 : 1))
        .map((d) => {
          const s = d.kind === "AVOIR" ? -1 : 1;
          return [d.number, formatIsoDate(d.issuedOn), d.clientName, kindLabel(d), { cents: s * d.totalHtCents }, { cents: s * d.totalVatCents }, { cents: s * d.totalTtcCents }];
        }),
      empty: "Aucune pièce sur cette période.",
    },
  ];
}

/** Section des frais (étape 2, ADR-037) : seulement si l'entreprise a une source de frais. */
function expenseSections(f: ActivityFigures): Section[] {
  const x = f.expenses;
  if (!x.hasSources) return [];
  const rows: Cell[][] = [
    ...x.byCategory.map((c) => [categoryLabel(c.category), { cents: c.cents }] as Cell[]),
    ["Achats et sous-traitance", { cents: x.directCents }],
    ["Tous vos frais", { cents: x.totalCents }],
    ["Après achats et sous-traitance", { cents: x.afterDirectCents }],
    ["Après tous vos frais", { cents: x.afterAllCents }],
  ];
  if (x.toClassify.count > 0) rows.push([`${formatCents(x.toClassify.cents)} de frais pas encore classés (${x.toClassify.count})`, ""]);
  if (x.vatUnknownCents > 0) rows.push(["dont comptés TTC, TVA à préciser", { cents: x.vatUnknownCents }]);
  return [{ title: "Vos frais par catégorie", header: ["", "Montant"], rows }];
}

export const plain = (cents: number) => {
  const a = Math.abs(cents);
  return `${cents < 0 ? "-" : ""}${Math.trunc(a / 100)},${String(a % 100).padStart(2, "0")}`;
};
export const csvCell = (s: string) => {
  const t = s.replace(/[\r\n;]+/g, " ").replace(/ {2,}/g, " ");
  const safe = /^[=+\-@\t]/.test(t) ? `'${t}` : t;
  return safe.includes('"') ? `"${safe.replace(/"/g, '""')}"` : safe;
};
const toCsv = (c: Cell) => (typeof c === "string" ? csvCell(c) : "cents" in c ? plain(c.cents) : c.bp === null ? "" : formatPercentBp(c.bp));
const toText = (c: Cell) => (typeof c === "string" ? c : "cents" in c ? formatCents(c.cents) : c.bp === null ? "—" : formatPercentBp(c.bp));

export function analyticsCsv(e: AnalyticsExport): string {
  const out = [`Analyse d'activité;${periodLabel(e.figures.period)}`, `Entreprise;${csvCell(e.company.legalName)}`, ...(e.company.siret ? [`SIRET;${e.company.siret}`] : []), ""];
  for (const s of sections(e)) {
    out.push(s.title, s.header.join(";"));
    if (s.rows.length === 0 && s.empty) out.push(s.empty);
    for (const r of s.rows) out.push(r.map(toCsv).join(";"));
    out.push("");
  }
  out.push(EXPORT_FOOTER);
  return `﻿${out.join("\r\n")}\r\n`;
}

export async function analyticsPdf(e: AnalyticsExport, at: Date): Promise<Uint8Array> {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const title = `Analyse d'activité — ${periodLabel(e.figures.period)}`;
  setMetadata(doc, title, e.company.legalName, at);
  const fonts: Fonts = { regular: await doc.embedFont(StandardFonts.Helvetica), bold: await doc.embedFont(StandardFonts.HelveticaBold) };
  const w = new Writer(doc, fonts);
  w.newPage();
  w.text(title, M, w.y + 16, { size: 16, bold: true });
  w.y += 26;
  w.text(e.company.legalName, M, w.y + 11, { size: 10.5 });
  w.y += 14;
  if (e.company.siret) {
    w.text(`SIRET ${groupSiret(e.company.siret)}`, M, w.y + 11, { size: 10, color: MUTED });
    w.y += 14;
  }
  w.y += 8;
  const width = A4.w - 2 * M;
  for (const s of sections(e)) {
    w.ensure(60);
    w.text(s.title, M, w.y + 13, { size: 12, bold: true });
    w.y += 20;
    const n = s.header.length;
    // Première colonne plus large ; montants alignés à droite.
    // Première colonne plus large ; montants alignés à droite (en-tête compris).
    let widths: number[];
    if (n >= 7) {
      const fixed = [76, 60, 0, 50, 72, 62, 74];
      fixed[2] = width - fixed.reduce((t, x) => t + x, 0);
      widths = fixed;
    } else {
      const first = n <= 2 ? width * 0.6 : n <= 3 ? width * 0.5 : width * 0.34;
      widths = [first, ...Array.from({ length: n - 1 }, () => (width - first) / (n - 1))];
    }
    const numeric = s.header.map((_, i) => s.rows.some((r) => typeof r[i] !== "string"));
    const head = () => {
      let x = M;
      s.header.forEach((h, i) => {
        w.text(h, numeric[i] ? x + widths[i]! - 4 : x + 4, w.y + 10, { size: 8.5, bold: true, color: MUTED, align: numeric[i] ? "right" : "left" });
        x += widths[i]!;
      });
      w.rule(w.y + 15);
      w.y += 18;
    };
    head();
    if (s.rows.length === 0 && s.empty) {
      w.text(s.empty, M + 4, w.y + 10, { size: 9.5, color: MUTED });
      w.y += 16;
    }
    for (const r of s.rows) {
      const cells = r.map((c, i) => ({ lines: wrap(toText(c), w.f.regular, 9, widths[i]! - 8), right: typeof c !== "string" }));
      const h = Math.max(...cells.map((c) => c.lines.length)) * 11 + 5;
      w.ensure(h, head);
      let x = M;
      cells.forEach((c, i) => {
        c.lines.forEach((t, k) => w.text(t, c.right ? x + widths[i]! - 4 : x + 4, w.y + 9 + k * 11, { size: 9, align: c.right ? "right" : "left" }));
        x += widths[i]!;
      });
      w.y += h;
      w.rule(w.y - 2);
    }
    w.y += 12;
  }
  w.ensure(40);
  wrap(EXPORT_FOOTER, w.f.regular, 9, width).forEach((t) => {
    w.text(t, M, w.y + 10, { size: 9, color: MUTED });
    w.y += 12;
  });
  footers(w, `${e.company.legalName} · ${title}`);
  return doc.save({ useObjectStreams: false });
}

// ---------------------------------------------------------------- Tableur « Mes frais »

export interface ExpensesExport {
  company: { legalName: string; siret: string | null };
  period: AnalyticsPeriod;
  /** Frais comptés de la période (classés, hors « pas un frais »). */
  rows: ExpenseRow[];
  chargesVat: boolean;
}

const ORIGIN = { RECUE: "Facture reçue", BANQUE: "Banque", SAISIE: "Saisi" } as const;

/** HT / TVA d'un frais : seulement quand la TVA a bien été retirée ; sinon colonnes vides (TTC compté). */
function htVat(r: ExpenseRow, chargesVat: boolean): [string, string] {
  const counted = r.countedCents!;
  if (!chargesVat || r.vatUnknown || r.vat?.mode === "NON_RECUPERABLE") return ["", ""];
  if (r.vat?.mode === "SANS_TVA") return [plain(counted), plain(0)];
  return [plain(counted), r.ttcCents === null ? "" : plain(r.ttcCents - counted)];
}

export function expensesCsv(e: ExpensesExport): string {
  const out = [`Mes frais;${periodLabel(e.period)}`, `Entreprise;${csvCell(e.company.legalName)}`, ...(e.company.siret ? [`SIRET;${e.company.siret}`] : []), ""];
  out.push("Date;Fournisseur;Libellé;Catégorie;HT;TVA;TTC;Origine;N° de facture;TVA à préciser");
  const rows = [...e.rows].sort((a, b) => (a.on === b.on ? a.key.localeCompare(b.key) : a.on < b.on ? -1 : 1));
  if (rows.length === 0) out.push("Aucun frais classé sur cette période.");
  for (const r of rows) {
    const [ht, vat] = htVat(r, e.chargesVat);
    out.push(
      [
        formatIsoDate(r.on),
        csvCell(r.supplier ?? ""),
        csvCell(r.label),
        csvCell(categoryLabel(r.category!)),
        ht,
        vat,
        r.ttcCents === null ? "" : plain(r.ttcCents),
        ORIGIN[r.source],
        csvCell(r.number ?? ""),
        e.chargesVat && r.vatUnknown ? "oui" : "",
      ].join(";"),
    );
  }
  out.push("", "Liste établie par Timbak à partir de vos frais classés. Ce n'est ni un bilan comptable, ni un conseil fiscal.");
  return `\uFEFF${out.join("\r\n")}\r\n`;
}
