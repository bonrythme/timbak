import { crc32, deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { PDFDocument, StandardFonts } from "@cantoo/pdf-lib";
import type { FrozenQuote } from "@timbak/shared";
import { buildQuotePdf } from "./quote-pdf.js";
import { pdfTextRuns, pdfTexts } from "./pdf-text.test-helper.js";

/** Petit PNG RGBA valide (signature factice), construit sans bibliothèque. */
function makePng(w: number, h: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 6, 0, 0, 0], 8);
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set([20, 30, 90, x % 7 === 0 ? 255 : 0], y * (w * 4 + 1) + 1 + x * 4);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
const PNG = makePng(300, 100);

const base: FrozenQuote = {
  number: "D-2026-0007",
  signedOn: "2026-12-13",
  signedAtIso: "2026-12-13T10:00:00.000Z",
  validUntil: "2027-01-12",
  company: {
    legalName: "PLOMBERIE DU LAGON",
    isIndividual: true,
    legalFormLabel: "Entrepreneur individuel",
    addressLine1: "12 RUE DES LILAS",
    addressLine2: null,
    postalCode: "97400",
    city: "SAINT-DENIS",
    siret: "73282932000074",
    paymentTerms: "Paiement à réception de facture.",
    freeQuote: true,
    insurerName: "Mutuelle Pro",
    insurancePolicy: "123-ABC",
    insuranceArea: "La Réunion",
  },
  client: { name: "Mme Payet", email: "payet@exemple.fr", phone: null, addressLine1: "1 chemin des Roses", addressLine2: null, postalCode: "97410", city: "Saint-Pierre" },
  site: "Maison, 1 chemin des Roses",
  note: "Accès par le portail.",
  lines: [
    { label: "Radiateur 1500 W", unit: "PIECE", qtyMilli: 2_000, unitPriceCents: 18_900, vatBp: 850, lineTotalCents: 37_800 },
    { label: "Pose radiateur", unit: "HEURE", qtyMilli: 3_000, unitPriceCents: 4_500, vatBp: 850, lineTotalCents: 13_500 },
  ],
  chargesVat: true,
  byRate: [{ vatBp: 850, baseCents: 51_300, vatCents: 4_361 }],
  totalHtCents: 51_300,
  totalVatCents: 4_361,
  totalTtcCents: 55_661,
  depositBp: 3000,
  depositCents: 16_698,
  territory: "REUNION",
};

describe("buildQuotePdf", () => {
  it("un PDF lisible avec numéro, montants et mentions", async () => {
    const pdf = await buildQuotePdf(base, PNG);
    expect(Buffer.from(pdf.slice(0, 5)).toString()).toBe("%PDF-");
    const doc = await PDFDocument.load(pdf);
    expect(doc.getPageCount()).toBe(1);
    const text = pdfTexts(pdf).join("\n");
    for (const s of ["PLOMBERIE DU LAGON EI", "Devis n° D-2026-0007", "13/12/2026", "12/01/2027", "Mme Payet", "Radiateur 1500 W", "189,00 €", "378,00 €", "Total HT", "513,00 €", "TVA 8,50 %", "43,61 €", "Total TTC", "556,61 €", "Acompte (30 %)", "166,98 €", "Paiement à réception de facture.", "Devis gratuit.", "Mutuelle Pro", "Bon pour accord", "SIRET 732 829 320 00074", "Page 1/1"])
      expect(text).toContain(s);
  });

  it("entreprise sans TVA : mention 293 B, pas de ligne de TVA", async () => {
    const pdf = await buildQuotePdf({ ...base, chargesVat: false, byRate: [], totalVatCents: 0, totalTtcCents: 51_300, lines: base.lines.map((l) => ({ ...l, vatBp: 0 })) }, PNG);
    const text = pdfTexts(pdf).join("\n");
    expect(text).toContain("TVA non applicable, article 293 B du CGI");
    expect(text).not.toContain("TVA 8,50 %");
  });

  it("franchise en métropole, devis signé le 02/01/2027 : mention L. 233-3 du CIBS", async () => {
    const pdf = await buildQuotePdf({ ...base, territory: "FR_METRO", signedOn: "2027-01-02", chargesVat: false, byRate: [], totalVatCents: 0, totalTtcCents: 51_300, lines: base.lines.map((l) => ({ ...l, vatBp: 0 })) }, PNG);
    const text = pdfTexts(pdf).join("\n");
    expect(text).toContain("TVA non applicable, article L. 233-3 du CIBS");
    expect(text).not.toContain("293 B");
  });

  it("200 lignes : plusieurs pages, en-tête du tableau répété, pagination", async () => {
    const lines = Array.from({ length: 200 }, (_, i) => ({ ...base.lines[0]!, label: `Article ${i + 1} avec une désignation assez longue pour devoir passer à la ligne dans la colonne` }));
    const pdf = await buildQuotePdf({ ...base, lines }, PNG);
    const doc = await PDFDocument.load(pdf);
    const n = doc.getPageCount();
    expect(n).toBeGreaterThan(3);
    const text = pdfTexts(pdf);
    // La dernière page peut ne porter que les totaux et la signature.
    expect(text.filter((t) => t === "Désignation").length).toBeGreaterThanOrEqual(n - 1);
    expect(text).toContain(`Page ${n}/${n}`);
    expect(text.join(" ")).toContain("Article 200");
  });

  it("reproductible : même devis, mêmes octets", async () => {
    const a = await buildQuotePdf(base, PNG);
    const b = await buildQuotePdf(base, PNG);
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
  });

  it("caractères impossibles dans la police : remplacés, jamais d'erreur", async () => {
    const pdf = await buildQuotePdf({ ...base, client: { ...base.client, name: "Mme Ŝ 🔧" } }, PNG);
    expect(pdfTexts(pdf).join("\n")).toContain("Mme ? ?");
  });

  it("textes à la longueur maximale : tout est écrit, rien ne sort de la page ni ne chevauche le bloc « DEVIS »", async () => {
    const long = (n: number, word = "Abcdefgh") => Array.from({ length: Math.ceil(n / (word.length + 1)) }, () => word).join(" ").slice(0, n);
    const q: FrozenQuote = {
      ...base,
      company: { ...base.company, addressLine1: long(120), addressLine2: long(120) },
      client: { ...base.client, name: long(120), email: `${"x".repeat(60)}@${"y".repeat(50)}.fr`, addressLine1: long(120), city: long(80) },
      site: `${long(150)}\n${long(149)}`,
      note: `Première ligne\n${long(900)}`,
    };
    const pdf = await buildQuotePdf(q, PNG);
    const doc = await PDFDocument.create();
    const fonts = { regular: await doc.embedFont(StandardFonts.Helvetica), bold: await doc.embedFont(StandardFonts.HelveticaBold) };
    const runs = pdfTextRuns(pdf);
    const width = (r: (typeof runs)[number]) => (r.bold ? fonts.bold : fonts.regular).widthOfTextAtSize(r.text, r.size);
    for (const r of runs) {
      expect({ t: r.text, x: r.x, right: r.x + width(r) <= 595.28 - 39.9 ? "ok" : r.x + width(r), left: r.x >= 39.9 }).toEqual({ t: r.text, x: r.x, right: "ok", left: true });
    }
    // Colonne de gauche de l'en-tête (entreprise) : s'arrête avant le bloc « DEVIS / n° / dates » aligné à droite.
    const devis = runs.filter((r) => /^(DEVIS|Devis n°|Date :|Valable jusqu)/.test(r.text));
    const devisLeft = Math.min(...devis.map((r) => r.x));
    for (const r of runs.filter((r) => r.x === 40 && r.y > 700)) expect(r.x + width(r)).toBeLessThan(devisLeft);
    // Rien de tronqué : tous les mots du lieu et de la note sont présents, la note garde son retour à la ligne.
    const all = runs.map((r) => r.text).join(" ");
    expect(all.split("Abcdefgh").length).toBeGreaterThan(20);
    expect(runs.some((r) => r.text === "Première ligne")).toBe(true);
    expect(all).toContain("@");
  });
});
