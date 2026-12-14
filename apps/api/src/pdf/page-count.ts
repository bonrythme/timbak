import { PDFDocument } from "@cantoo/pdf-lib";

/** Nombre de pages d'un PDF reçu, sans rien en garder ; null si le fichier n'est pas un PDF lisible. */
export async function countPdfPages(pdf: Uint8Array): Promise<number | null> {
  try {
    const doc = await PDFDocument.load(pdf, { ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: true });
    return doc.getPageCount();
  } catch {
    return null;
  }
}
