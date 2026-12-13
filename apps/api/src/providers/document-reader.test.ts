import { describe, expect, it } from "vitest";
import { createFakeDocumentReader, FAKE_DOCUMENT_MARKER } from "./document-reader.js";

const pdf = (text: string) => new TextEncoder().encode(`%PDF-1.4\n${text}\n%%EOF`);
const req = (bytes: Uint8Array) => ({ pdf: bytes, schemaName: "facture", schema: {}, prompt: "consigne", pages: [0, 1, 2] });

describe("faux lecteur de documents", () => {
  it("rend les réponses prévues dans l'ordre, puis INDISPONIBLE", async () => {
    const r = createFakeDocumentReader([{ a: 1 }, { fakeFailure: "REPONSE_INVALIDE" }]);
    expect(await r.read(req(pdf("x")))).toEqual({ ok: true, json: { a: 1 }, pages: 1 });
    expect(await r.read(req(pdf("x")))).toEqual({ ok: false, reason: "REPONSE_INVALIDE", pages: 1 });
    expect(await r.read(req(pdf("x")))).toEqual({ ok: false, reason: "INDISPONIBLE" });
    expect(r.model).toBe("mistral-ocr-4-1");
    expect(r.calls).toHaveLength(3);
  });
  it("mode développement : lit la réponse écrite dans le PDF après le marqueur", async () => {
    const r = createFakeDocumentReader("from-pdf");
    const json = { kind: "AUTRE", lines: [], clientAddress: "INCONNU" };
    expect(await r.read(req(pdf(`${FAKE_DOCUMENT_MARKER}${JSON.stringify(json)}`)))).toEqual({ ok: true, json, pages: 1 });
    expect(await r.read(req(pdf("sans marqueur")))).toMatchObject({ ok: true, json: { kind: "FACTURE" } });
  });
});
