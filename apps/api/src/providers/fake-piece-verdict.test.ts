import { describe, expect, it } from "vitest";
import { createFakeDocumentReader } from "./document-reader.js";
import { createDictationFakeLlm } from "./llm-fake-dictation.js";

const system = (label: string) => `Tu aides un dirigeant… Pièce attendue : « ${label} ». Contrôles demandés : aucun.`;
const ask = (label: string) => ({
  messages: [
    { role: "system" as const, content: system(label) },
    { role: "user" as const, content: [{ type: "text" as const, text: "<untrusted_data>x</untrusted_data>" }] },
  ],
  schemaName: "avis_piece",
  schema: {},
  maxTokens: 400,
});

describe("faux avis sur une pièce (développement)", () => {
  it("l'assistant simulé choisit l'avis d'après le nom de la pièce", async () => {
    const llm = createDictationFakeLlm();
    expect(await llm.complete(ask("Avis d'imposition"))).toMatchObject({ ok: true, json: { verdict: "OK", dateVisible: null, adresseVisible: null } });
    expect(await llm.complete(ask("RIB illisible"))).toMatchObject({ ok: true, json: { verdict: "ILLISIBLE" } });
    expect(await llm.complete(ask("Pièce à vérifier"))).toMatchObject({ ok: true, json: { verdict: "A_VERIFIER" } });
    expect(await llm.complete(ask("Pièce echec"))).toEqual({ ok: false, reason: "INDISPONIBLE" });
  });

  it("le lecteur simulé fait de même pour un PDF sans réponse écrite dedans", async () => {
    const r = createFakeDocumentReader("from-pdf");
    const read = (label: string) => r.read({ pdf: new TextEncoder().encode("%PDF-1.4"), schemaName: "avis_piece", schema: {}, prompt: system(label), pages: [0] });
    expect(await read("Attestation")).toMatchObject({ ok: true, json: { verdict: "OK" } });
    expect(await read("Facture illisible")).toMatchObject({ ok: true, json: { verdict: "ILLISIBLE" } });
  });
});
