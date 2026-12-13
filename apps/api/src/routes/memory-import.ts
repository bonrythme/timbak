import type { Db, Role } from "@timbak/db";
import { INVOICE_ANNOTATION_JSON_SCHEMA, INVOICE_ANNOTATION_PROMPT, memoryProposalResponseSchema, toInvoiceExtraction, type MemoryProposalResponse } from "@timbak/shared";
import type { FastifyInstance } from "fastify";
import { meteredDocumentReader } from "../ai/metered.js";
import { MEMORY_IMPORT } from "../ai/tasks.js";
import { authOf } from "../auth/plugin.js";
import type { DocumentReader } from "../providers/document-reader.js";

/**
 * Import d'anciennes factures dans la Mémoire (ADR-024) : **proposition seulement**. La route lit un PDF, renvoie ce
 * qu'elle a compris (nettoyé, converti) et n'écrit jamais `company_memory` : le dirigeant corrige puis enregistre par
 * `PUT /company/memory`. Le PDF n'est ni conservé ni journalisé ; le journal ne porte que la raison et les pages.
 */
const ADMIN_ONLY: { access: "auth"; roles: Role[] } = { access: "auth", roles: ["ADMIN"] };
export const MAX_PDF_BYTES = 5 * 1024 * 1024;
const PAGES = [0, 1, 2];
const PDF_MAGIC = Buffer.from("%PDF-", "latin1");

export function memoryImportRoutes(app: FastifyInstance, deps: { db: Db; reader: DocumentReader | null; now: () => Date }): void {
  void app.register(async (scope) => {
    // Analyseur limité à ce périmètre : le reste de l'API n'accepte toujours que du JSON.
    scope.addContentTypeParser("application/pdf", { parseAs: "buffer", bodyLimit: MAX_PDF_BYTES }, (_req, body, done) => done(null, body));

    scope.post("/company/memory/proposal", { config: ADMIN_ONLY, bodyLimit: MAX_PDF_BYTES }, async (request, reply) => {
      const body = request.body;
      if (!Buffer.isBuffer(body) || body.length < PDF_MAGIC.length || !body.subarray(0, PDF_MAGIC.length).equals(PDF_MAGIC)) {
        return reply.code(415).send({ error: "PAS_UN_PDF" });
      }
      const answer = (r: MemoryProposalResponse, pages = 0) => {
        request.log.info({ raison: r.ok ? "OK" : r.reason, pages }, "import mémoire");
        return memoryProposalResponseSchema.parse(r);
      };
      if (!deps.reader) return answer({ ok: false, reason: "INDISPONIBLE" });

      const auth = authOf(request);
      const reader = meteredDocumentReader(
        { db: deps.db, now: deps.now, reader: deps.reader, log: (event, fields) => request.log.warn(fields, event) },
        { orgId: auth.orgId, task: MEMORY_IMPORT },
      );
      const r = await reader.read({ pdf: body, schemaName: "facture_ou_devis", schema: INVOICE_ANNOTATION_JSON_SCHEMA, prompt: INVOICE_ANNOTATION_PROMPT, pages: PAGES });
      const pages = r.ok ? r.pages : (("pages" in r ? r.pages : 0) ?? 0);
      if (!r.ok) return answer({ ok: false, reason: r.reason === "BUDGET" ? "BUDGET" : r.reason === "INDISPONIBLE" ? "INDISPONIBLE" : "ILLISIBLE" }, pages);
      const extraction = toInvoiceExtraction(r.json);
      if (extraction === "PAS_UNE_FACTURE" || extraction === "ILLISIBLE") return answer({ ok: false, reason: extraction }, pages);
      return answer({ ok: true, extraction }, pages);
    });
  });
}
