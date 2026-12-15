import { FAKE_PIECE_SCHEMA, fakePieceVerdict } from "./fake-piece-verdict.js";

/**
 * Interface neutre de lecture de document (ADR-024) : le reste du code ne connaît pas le fournisseur.
 * Toujours avec une réponse imposée (schéma JSON) ; le résultat est revalidé par l'appelant.
 * Le texte des pages n'est jamais rendu : seule la réponse imposée et le nombre de pages lues sortent d'ici.
 */
export interface DocumentReadRequest {
  pdf: Uint8Array;
  schemaName: string;
  schema: object;
  prompt: string;
  /** Pages à lire, numérotées à partir de 0. */
  pages: number[];
}
export type DocumentReadResult = { ok: true; json: unknown; pages: number } | { ok: false; reason: "INDISPONIBLE" | "REPONSE_INVALIDE"; pages?: number };

export interface DocumentReader {
  /** Identifiant du modèle (sert au tarif et au compteur). */
  model: string;
  read(req: DocumentReadRequest): Promise<DocumentReadResult>;
}

/** Développement et tests de bout en bout : un PDF peut porter sa réponse simulée après ce marqueur, sur une ligne. */
export const FAKE_DOCUMENT_MARKER = "TIMBAK-FAKE-ANNOTATION:";
const DEMO_INVOICE = Object.freeze({
  kind: "FACTURE",
  lines: [
    { label: "Dépannage à domicile", unitPriceText: "65,00 €" },
    { label: "Remplacement de mitigeur", unitPriceText: "120,00 €" },
  ],
  clientAddress: "VOUS",
});

/**
 * Faux lecteur : soit une liste de réponses rendues dans l'ordre (tests), soit `"from-pdf"` (`MISTRAL_MODE=fake`) :
 * la réponse écrite dans le PDF après le marqueur, sinon une facture de démonstration.
 */
export function createFakeDocumentReader(script: unknown[] | "from-pdf", model = "mistral-ocr-4-1"): DocumentReader & { calls: DocumentReadRequest[] } {
  const calls: DocumentReadRequest[] = [];
  let i = 0;
  return {
    model,
    calls,
    async read(req) {
      calls.push(req);
      if (script === "from-pdf") {
        const text = new TextDecoder("utf-8").decode(req.pdf);
        const at = text.indexOf(FAKE_DOCUMENT_MARKER);
        if (at < 0) {
          if (req.schemaName !== FAKE_PIECE_SCHEMA) return { ok: true, json: structuredClone(DEMO_INVOICE), pages: 1 };
          const v = fakePieceVerdict(req.prompt);
          return v.ok ? { ...v, pages: 1 } : v;
        }
        const line = text.slice(at + FAKE_DOCUMENT_MARKER.length).split(/\r?\n/)[0] ?? "";
        try {
          return { ok: true, json: JSON.parse(line), pages: 1 };
        } catch {
          return { ok: false, reason: "REPONSE_INVALIDE", pages: 1 };
        }
      }
      const next = script[i++];
      if (next === undefined) return { ok: false, reason: "INDISPONIBLE" };
      if (typeof next === "object" && next !== null && "fakeFailure" in next) {
        return { ok: false, reason: (next as { fakeFailure: "INDISPONIBLE" | "REPONSE_INVALIDE" }).fakeFailure, pages: 1 };
      }
      return { ok: true, json: next, pages: 1 };
    },
  };
}
