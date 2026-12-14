import { STATEMENT_JSON_SCHEMA, STATEMENT_PROMPT, toStatement, type PdfStatement } from "@timbak/shared";
import type { MeteredDocumentReadResult } from "./ai/metered.js";
import { countPdfPages } from "./pdf/page-count.js";
import type { DocumentReadRequest } from "./providers/document-reader.js";

/**
 * Relevé PDF (T2.4 étape 2, ADR-031) : lu par le module de lecture de documents (ADR-024), compté au budget de
 * l'assistant. Le PDF n'est ni conservé ni journalisé. Taille et pages vérifiées **avant** tout appel payant.
 */
export const MAX_STATEMENT_BYTES = 5 * 1024 * 1024;
export const MAX_STATEMENT_PAGES = 10;
const PDF_MAGIC = new TextEncoder().encode("%PDF-");

export type PdfStatementFailure = "TROP_LONG" | "INDISPONIBLE" | "ILLISIBLE" | "PLAFOND" | "PAS_UN_PDF" | "PAS_UN_RELEVE";

/** `reader` : lecteur déjà compté (`meteredDocumentReader`), null si la lecture n'est pas configurée. */
export async function readPdfStatement(
  reader: { read(req: DocumentReadRequest): Promise<MeteredDocumentReadResult> } | null,
  pdf: Uint8Array,
): Promise<PdfStatement | { error: PdfStatementFailure }> {
  if (pdf.length > MAX_STATEMENT_BYTES) return { error: "TROP_LONG" };
  if (pdf.length < PDF_MAGIC.length || PDF_MAGIC.some((b, i) => pdf[i] !== b)) return { error: "PAS_UN_PDF" };
  const pages = await countPdfPages(pdf);
  if (pages === null || pages === 0) return { error: "PAS_UN_PDF" };
  if (pages > MAX_STATEMENT_PAGES) return { error: "TROP_LONG" };
  if (!reader) return { error: "INDISPONIBLE" };
  const r = await reader.read({
    pdf,
    schemaName: "releve_bancaire",
    schema: STATEMENT_JSON_SCHEMA,
    prompt: STATEMENT_PROMPT,
    pages: Array.from({ length: pages }, (_, i) => i),
  });
  if (!r.ok) return { error: r.reason === "BUDGET" ? "PLAFOND" : r.reason === "INDISPONIBLE" ? "INDISPONIBLE" : "ILLISIBLE" };
  return toStatement(r.json);
}
