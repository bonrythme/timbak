import { inflateSync } from "node:zlib";
import { PDFDocument, PDFName, PDFString, StandardFonts, degrees } from "@cantoo/pdf-lib";
import type { Placement } from "@timbak/shared";
import { describe, expect, it } from "vitest";
import { pdfTexts } from "./pdf-text.test-helper.js";
import { makePng } from "./png-fixture.test-helper.js";
import { inspectExternalPdf, signExternalPdf } from "./sign-external.js";

const PNG = makePng(300, 100);
const STAMP = { legalName: "Carrelage Payet", addressLine1: "12 rue des Lilas", addressLine2: null, postalCode: "97400", city: "Saint-Denis", siret: "12345678900011" };
const at = (page: number, x: number, y: number, o: Partial<Placement> = {}): Placement => ({ page, x, y, size: "NORMAL", kind: "COMPLET", ...o });

async function pdf(pages: number, o: { rotate?: number; crop?: [number, number, number, number]; build?: (d: PDFDocument) => void | Promise<void> } = {}): Promise<Uint8Array> {
  const d = await PDFDocument.create({ updateMetadata: false });
  const f = await d.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pages; i++) {
    const p = d.addPage([595, 842]);
    p.drawText(`Contrat page ${i + 1}`, { x: 50, y: 780, size: 12, font: f });
    if (o.rotate) p.setRotation(degrees(o.rotate));
    if (o.crop) p.setCropBox(...o.crop);
  }
  await o.build?.(d);
  return d.save({ useObjectStreams: false });
}

/** Textes dessinés avec leur matrice (a b c d e f Tm), toutes pages confondues. */
function runs(bytes: Uint8Array): { text: string; m: number[] }[] {
  const s = Buffer.from(bytes).toString("latin1");
  const out: { text: string; m: number[] }[] = [];
  for (const st of s.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    let c: string;
    try {
      c = inflateSync(Buffer.from(st[1]!, "latin1")).toString("latin1");
    } catch {
      c = st[1]!;
    }
    for (const r of c.matchAll(/([\d.-]+) ([\d.-]+) ([\d.-]+) ([\d.-]+) ([\d.-]+) ([\d.-]+) Tm\s*<([0-9A-Fa-f]*)> Tj/g)) {
      out.push({ text: Buffer.from(r[7]!, "hex").toString("latin1"), m: r.slice(1, 7).map(Number) });
    }
  }
  return out;
}
const dateRuns = (b: Uint8Array) => runs(b).filter((r) => r.text.startsWith("Sign"));

const sign = (bytes: Uint8Array, placements: Placement[]) => signExternalPdf({ pdf: bytes, placements, signaturePng: PNG, stamp: STAMP, signedOn: "2026-12-15" });

describe("PDF importé : contrôle à l'import (T3.3)", () => {
  it("PDF simple accepté, nombre de pages lu", async () => {
    expect(await inspectExternalPdf(await pdf(3))).toEqual({ ok: true, pageCount: 3, hasPriorSignature: false });
  });

  it("pas un PDF, fichier tronqué, trop de pages, trop gros : refus propre", async () => {
    expect(await inspectExternalPdf(Buffer.from("hello"))).toEqual({ ok: false, reason: "PAS_UN_PDF" });
    const good = await pdf(1);
    expect(await inspectExternalPdf(good.slice(0, 200))).toEqual({ ok: false, reason: "PDF_ILLISIBLE" });
    expect(await inspectExternalPdf(await pdf(51))).toEqual({ ok: false, reason: "TROP_DE_PAGES" });
    const big = new Uint8Array(10 * 1024 * 1024 + 1);
    big.set(Buffer.from("%PDF-1.7"));
    expect(await inspectExternalPdf(big)).toEqual({ ok: false, reason: "TROP_GROS" });
  });

  it("PDF chiffré (même sans mot de passe d'ouverture) : protégé, jamais contourné", async () => {
    const enc = await pdf(1, { build: (d) => d.encrypt({ userPassword: "", ownerPassword: "proprio", permissions: { modifying: false } }) });
    expect(await inspectExternalPdf(enc)).toEqual({ ok: false, reason: "PDF_PROTEGE" });
    await expect(sign(enc, [at(1, 0.5, 0.5)])).rejects.toThrow();
  });

  it("PDF chiffré enregistré en flux d'objets (cas courant) : dit « protégé », pas « abîmé »", async () => {
    const d = await PDFDocument.create();
    d.addPage([595, 842]);
    d.encrypt({ userPassword: "", ownerPassword: "proprio", permissions: { modifying: false } });
    const enc = await d.save({ useObjectStreams: true });
    expect(await inspectExternalPdf(enc)).toEqual({ ok: false, reason: "PDF_PROTEGE" });
  });

  it("formulaire dynamique refusé ; signature électronique déjà présente détectée", async () => {
    const xfa = await pdf(1, {
      build: (d) => {
        // Sans passer par getForm() : la bibliothèque retirerait les données XFA à l'enregistrement.
        d.catalog.set(PDFName.of("AcroForm"), d.context.obj({ Fields: [], XFA: [PDFString.of("template"), PDFString.of("<xdp/>")] }));
      },
    });
    expect(await inspectExternalPdf(xfa)).toEqual({ ok: false, reason: "FORMULAIRE_DYNAMIQUE" });

    const signed = await pdf(1, {
      build: (d) => {
        const v = d.context.obj({ Type: "Sig", Filter: "Adobe.PPKLite", Contents: PDFString.of("x") });
        const field = d.context.register(d.context.obj({ FT: "Sig", T: PDFString.of("Signature1"), V: d.context.register(v), Rect: [0, 0, 0, 0] }));
        d.catalog.set(PDFName.of("AcroForm"), d.context.obj({ Fields: [field], SigFlags: 3 }));
      },
    });
    expect(await inspectExternalPdf(signed)).toEqual({ ok: true, pageCount: 1, hasPriorSignature: true });
  });
});

describe("PDF importé : pose de la signature et du tampon (T3.3)", () => {
  it("page droite : date et raison sociale écrites au point cliqué, original intact", async () => {
    const original = await pdf(1);
    const copy = original.slice();
    const out = await sign(original, [at(1, 0.5, 0.5)]);
    expect(Buffer.from(original).equals(Buffer.from(copy))).toBe(true);
    const texts = runs(out).map((r) => r.text);
    expect(texts).toContain("Signé le 15/12/2026".replace("é", "\xe9"));
    expect(texts.some((t) => t.includes("Carrelage Payet"))).toBe(true);
    const [d] = dateRuns(out);
    expect(d!.m.slice(0, 4)).toEqual([1, 0, 0, 1]);
    // Bloc de 230 × 92 centré en (297,5 ; 421) : la date est en haut à gauche du bloc.
    expect(d!.m[4]).toBeCloseTo(297.5 - 115, 0);
    expect(d!.m[5]).toBeGreaterThan(421);
    expect(d!.m[5]).toBeLessThan(421 + 46);
  });

  it("plusieurs blocs : un par page demandée ; paraphe = signature seule", async () => {
    const out = await sign(await pdf(3), [at(1, 0.5, 0.9), at(3, 0.5, 0.9), at(2, 0.9, 0.94, { kind: "PARAPHE", size: "PETIT" })]);
    expect(dateRuns(out)).toHaveLength(2);
    expect((await PDFDocument.load(out)).getPageCount()).toBe(3);
  });

  it("page tournée de 90° : texte tourné pour être droit à l'écran, au point cliqué", async () => {
    const out = await sign(await pdf(1, { rotate: 90 }), [at(1, 0.5, 0.5)]);
    const [d] = dateRuns(out);
    expect(d!.m.slice(0, 4).map((v) => Math.round(v))).toEqual([0, 1, -1, 0]);
    // Affiché 842 × 595 : centre (421 ; 297,5) → PDF (297,5 ; 421) ; la date est en haut à gauche du bloc affiché.
    expect(d!.m[4]).toBeGreaterThan(297.5 - 46);
    expect(d!.m[4]).toBeLessThan(297.5);
    expect(d!.m[5]).toBeCloseTo(421 - 115, 0);
  });

  it("zone visible décalée (scan) : bloc dans la zone visible", async () => {
    const out = await sign(await pdf(1, { crop: [100, 200, 300, 400] }), [at(1, 0, 1)]);
    const [d] = dateRuns(out);
    expect(d!.m[4]).toBeCloseTo(100, 0);
    expect(d!.m[5]).toBeGreaterThan(200);
    expect(d!.m[5]).toBeLessThan(200 + 92);
  });

  it("formulaire rempli : champs figés avant la pose", async () => {
    const form = await pdf(1, {
      build: (d) => {
        const f = d.getForm().createTextField("nom");
        f.setText("Jean Payet");
        f.addToPage(d.getPage(0), { x: 50, y: 600, width: 200, height: 20 });
      },
    });
    const out = await sign(form, [at(1, 0.5, 0.9)]);
    expect((await PDFDocument.load(out)).getForm().getFields()).toHaveLength(0);
    expect(pdfTexts(out)).toContain("Jean Payet");
  });

  it("mêmes entrées → mêmes octets", async () => {
    const src = await pdf(2);
    const a = await sign(src, [at(1, 0.3, 0.3)]);
    const b = await sign(src, [at(1, 0.3, 0.3)]);
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
  });
});
