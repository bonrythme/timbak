import { PDFDocument } from "@cantoo/pdf-lib";
import { describe, expect, it } from "vitest";
import { readPdfStatement, MAX_STATEMENT_BYTES, MAX_STATEMENT_PAGES } from "./bank-pdf.js";
import { createFakeDocumentReader, type DocumentReadRequest } from "./providers/document-reader.js";

async function pdfOf(pages: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage();
  return doc.save();
}

const ANNOTATION = {
  isBankStatement: true,
  openingBalanceText: "100,00",
  closingBalanceText: "150,00",
  periodStartText: "01/11/2026",
  periodEndText: "30/11/2026",
  accountEndText: "",
  lines: [{ dateText: "03/11", label: "VIR CLIENT", amountText: "50,00", direction: "ENTREE" }],
};

/** Lecteur compté simulé : `budget: false` = plafond atteint (aucun appel). */
function metered(script: unknown[], budget = true) {
  const fake = createFakeDocumentReader(script);
  return {
    calls: fake.calls as DocumentReadRequest[],
    reader: { read: async (req: DocumentReadRequest) => (budget ? fake.read(req) : ({ ok: false, reason: "BUDGET" } as const)) },
  };
}

describe("lecture d'un relevé PDF (lecteur simulé uniquement)", () => {
  it("lit toutes les pages présentes, avec le schéma imposé, et rend le relevé converti", async () => {
    const m = metered([ANNOTATION]);
    const r = await readPdfStatement(m.reader, await pdfOf(3));
    if ("error" in r) throw new Error(r.error);
    expect(m.calls).toHaveLength(1);
    expect(m.calls[0]!.pages).toEqual([0, 1, 2]);
    expect(m.calls[0]!.schemaName).toBe("releve_bancaire");
    expect(r.openingCents).toBe(10_000);
    expect(r.lines).toHaveLength(1);
  });

  it(`plus de ${MAX_STATEMENT_PAGES} pages ou plus de 5 Mo : TROP_LONG sans appel`, async () => {
    const m = metered([ANNOTATION]);
    expect(await readPdfStatement(m.reader, await pdfOf(11))).toEqual({ error: "TROP_LONG" });
    const big = new Uint8Array(MAX_STATEMENT_BYTES + 1);
    big.set(new TextEncoder().encode("%PDF-1.7\n"));
    expect(await readPdfStatement(m.reader, big)).toEqual({ error: "TROP_LONG" });
    expect(m.calls).toHaveLength(0);
  });

  it("pas un PDF : PAS_UN_PDF sans appel", async () => {
    const m = metered([ANNOTATION]);
    expect(await readPdfStatement(m.reader, new TextEncoder().encode("Date;Libellé;Montant"))).toEqual({ error: "PAS_UN_PDF" });
    expect(await readPdfStatement(m.reader, new TextEncoder().encode("%PDF-1.7 abîmé"))).toEqual({ error: "PAS_UN_PDF" });
    expect(m.calls).toHaveLength(0);
  });

  it("plafond du mois atteint : PLAFOND sans appel au fournisseur", async () => {
    const m = metered([ANNOTATION], false);
    expect(await readPdfStatement(m.reader, await pdfOf(1))).toEqual({ error: "PLAFOND" });
    expect(m.calls).toHaveLength(0);
  });

  it("lecture indisponible, réponse hors schéma, document qui n'est pas un relevé", async () => {
    expect(await readPdfStatement(null, await pdfOf(1))).toEqual({ error: "INDISPONIBLE" });
    expect(await readPdfStatement(metered([{ fakeFailure: "INDISPONIBLE" }]).reader, await pdfOf(1))).toEqual({ error: "INDISPONIBLE" });
    expect(await readPdfStatement(metered([{ fakeFailure: "REPONSE_INVALIDE" }]).reader, await pdfOf(1))).toEqual({ error: "ILLISIBLE" });
    expect(await readPdfStatement(metered([{ foo: 1 }]).reader, await pdfOf(1))).toEqual({ error: "ILLISIBLE" });
    expect(await readPdfStatement(metered([{ ...ANNOTATION, isBankStatement: false }]).reader, await pdfOf(1))).toEqual({ error: "PAS_UN_RELEVE" });
  });
});
