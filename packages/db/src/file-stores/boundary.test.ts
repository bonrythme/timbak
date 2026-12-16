import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import * as stores from "./index.js";

/*
 * Frontière des octets (T4.3 1b, ADR-048) : seuls les modules de rangement lisent ou écrivent les octets d'un fichier
 * gardé en base. Les métadonnées (taille, empreinte, date d'effacement) restent lisibles ailleurs. Garde-fou par
 * lecture du code, pas une preuve : il attrape les formes d'accès utilisées dans ce dépôt.
 */
const root = join(__dirname, "../../../..");
const SKIP = ["node_modules", "dist", ".git", ".superpowers", "migrations", "docs", "e2e"];
/** Amorces de tests (pas du code livré). */
const SEEDERS = [/\.test\.tsx?$/, /test-helpers\.ts$/, /test-support\.ts$/];

function sources(): { path: string; text: string }[] {
  const out: { path: string; text: string }[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (SKIP.includes(name)) continue;
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(ts|tsx)$/.test(name) && !SEEDERS.some((r) => r.test(name))) out.push({ path: relative(root, p), text: readFileSync(p, "utf8") });
    }
  };
  walk(join(root, "apps"));
  walk(join(root, "packages"));
  return out;
}

const BYTE_TABLES = "invoiceDocuments|quoteDocuments|receivedInvoiceFiles|einvoiceOutgoingFiles|externalDocumentFiles|leaderSignatures|fieldReportContents|folderFileContents";
const RULES: { name: string; re: RegExp }[] = [
  { name: "colonne d'octets (Drizzle)", re: /\b(invoiceDocuments\.pdf|quoteDocuments\.pdf|receivedInvoiceFiles\.content|einvoiceOutgoingFiles\.content|externalDocumentFiles\.content|leaderSignatures\.imagePng|fieldReportContents\.content|folderFileContents\.content)\b/ },
  { name: "écriture dans une table d'octets", re: new RegExp(`\\.(insert|update)\\((${BYTE_TABLES})\\)`) },
  { name: "lecture de toutes les colonnes", re: new RegExp(`select\\(\\)\\s*\\.from\\((${BYTE_TABLES})\\)`) },
  { name: "octets en SQL brut", re: /select\s+(\w+\.)?(pdf|content|image_png)\s+(as|from)\b/i },
];
const ALLOWED = (p: string) => /^packages\/db\/src\/(file-stores\/[\w-]+|media-store|folder-store|schema\/[\w-]+)\.ts$/.test(p);

describe("frontière des octets", () => {
  it("seuls les modules de rangement lisent ou écrivent des octets", () => {
    const hits: string[] = [];
    for (const f of sources()) {
      if (ALLOWED(f.path)) continue;
      for (const r of RULES) if (r.re.test(f.text)) hits.push(`${f.path} : ${r.name}`);
    }
    expect(hits).toEqual([]);
  });

  it("les modules des factures, devis et signature n'exposent ni purge ni suppression", () => {
    for (const s of [stores.invoicePdfs, stores.quotePdfs, stores.receivedInvoiceFileStore, stores.einvoiceOutgoingFileStore, stores.signatureImages]) {
      expect(Object.keys(s).filter((k) => /purge|delete|erase|remove/i.test(k))).toEqual([]);
    }
    expect(Object.keys(stores.externalDocumentFileStore)).toContain("purge");
  });
});
