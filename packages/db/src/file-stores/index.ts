/*
 * Un module par table d'octets (T4.3 1b, ADR-048) : seuls ces fichiers (et `media-store.ts`, `folder-store.ts`)
 * écrivent ou lisent les octets d'un fichier gardé en base. Un passage à un stockage objet en UE ne changerait
 * que ces modules. Les modules des factures, devis et signature n'ont ni `purge` ni `delete` : ces fichiers ne sont
 * jamais effacés par le code (test de frontière).
 */
export { invoicePdfs } from "./invoice-pdf.js";
export { quotePdfs } from "./quote-pdf.js";
export { receivedInvoiceFileStore, type ReceivedFileRow } from "./received-invoice-files.js";
export { einvoiceOutgoingFileStore } from "./einvoice-outgoing-files.js";
export { externalDocumentFileStore } from "./external-document-files.js";
export { signatureImages } from "./signature-image.js";
