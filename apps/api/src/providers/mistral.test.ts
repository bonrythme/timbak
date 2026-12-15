import { describe, expect, it } from "vitest";
import { checkMistralModel, createMistralDocumentReader, createMistralLlm } from "./mistral.js";

type Call = { url: string; init: RequestInit };
function fakeFetch(respond: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fn = (async (url: string | URL, init?: RequestInit) => {
    const call = { url: String(url), init: init ?? {} };
    calls.push(call);
    return respond(call);
  }) as typeof fetch;
  return { fn, calls };
}
/** Une réponse d'erreur dont on n'a pas le droit de lire le corps. */
function errorResponse(status: number): Response {
  const r = new Response(null, { status });
  for (const m of ["text", "json", "arrayBuffer", "blob"] as const) {
    Object.defineProperty(r, m, { value: () => { throw new Error("corps d'erreur lu"); } });
  }
  return r;
}
const ok = (content: string, finish = "stop") =>
  new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: finish }], usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 } }), { status: 200 });
const req = { messages: [{ role: "system" as const, content: "consignes" }], schemaName: "etape", schema: { type: "object" }, maxTokens: 256 };

describe("module Mistral", () => {
  it("image : partie image_url en data: (chaîne), texte à côté, sortie structurée stricte (doc « Vision » du 15/12/2026)", async () => {
    const f = fakeFetch(() => ok('{"verdict":"OK"}'));
    const llm = createMistralLlm({ apiKey: "k", model: "mistral-small-latest", fetchFn: f.fn });
    const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 1, 2]);
    await llm.complete({ ...req, messages: [{ role: "system", content: "consignes" }, { role: "user", content: [{ type: "text", text: "pièce" }, { type: "image", mime: "image/jpeg", data: jpeg }] }] });
    const body = JSON.parse(String(f.calls[0]!.init.body));
    expect(body.messages[1]).toEqual({ role: "user", content: [{ type: "text", text: "pièce" }, { type: "image_url", image_url: `data:image/jpeg;base64,${Buffer.from(jpeg).toString("base64")}` }] });
    expect(body.messages[0]).toEqual({ role: "system", content: "consignes" });
    expect(body.response_format.json_schema.strict).toBe(true);
  });

  it("appelle uniquement https://api.eu.mistral.ai/v1/chat/completions, avec sortie structurée stricte", async () => {
    const f = fakeFetch(() => ok('{"a":1}'));
    const llm = createMistralLlm({ apiKey: "cle-test", model: "mistral-small-latest", fetchFn: f.fn });
    const r = await llm.complete(req);
    expect(r).toEqual({ ok: true, json: { a: 1 }, usage: { inputTokens: 120, outputTokens: 30 } });
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]!.url).toBe("https://api.eu.mistral.ai/v1/chat/completions");
    expect((f.calls[0]!.init.headers as Record<string, string>)["authorization"]).toBe("Bearer cle-test");
    const body = JSON.parse(String(f.calls[0]!.init.body));
    expect(body).toMatchObject({
      model: "mistral-small-latest",
      temperature: 0,
      max_tokens: 256,
      response_format: { type: "json_schema", json_schema: { name: "etape", schema: { type: "object" }, strict: true } },
    });
    expect(f.calls[0]!.init.signal).toBeInstanceOf(AbortSignal);
  });

  it("contenu non JSON ou tronqué → REPONSE_INVALIDE, avec la consommation", async () => {
    for (const resp of [() => ok("pas du json"), () => ok('{"a":1}', "length")]) {
      const llm = createMistralLlm({ apiKey: "k", model: "m", fetchFn: fakeFetch(resp).fn });
      expect(await llm.complete(req)).toEqual({ ok: false, reason: "REPONSE_INVALIDE", usage: { inputTokens: 120, outputTokens: 30 } });
    }
  });

  it("400, 401, 403, 422 → REFUS ; 429, 5xx, panne, délai → INDISPONIBLE ; corps d'erreur jamais lu", async () => {
    for (const status of [400, 401, 403, 422]) {
      const llm = createMistralLlm({ apiKey: "k", model: "m", fetchFn: fakeFetch(() => errorResponse(status)).fn });
      expect(await llm.complete(req)).toEqual({ ok: false, reason: "REFUS" });
    }
    for (const status of [429, 500, 503]) {
      const llm = createMistralLlm({ apiKey: "k", model: "m", fetchFn: fakeFetch(() => errorResponse(status)).fn });
      expect(await llm.complete(req)).toEqual({ ok: false, reason: "INDISPONIBLE" });
    }
    const down = createMistralLlm({ apiKey: "k", model: "m", fetchFn: fakeFetch(() => { throw new TypeError("fetch failed"); }).fn });
    expect(await down.complete(req)).toEqual({ ok: false, reason: "INDISPONIBLE" });
  });

  it("réponse 200 de forme inattendue → REPONSE_INVALIDE sans planter", async () => {
    const llm = createMistralLlm({ apiKey: "k", model: "m", fetchFn: fakeFetch(() => new Response("{}", { status: 200 })).fn });
    expect(await llm.complete(req)).toEqual({ ok: false, reason: "REPONSE_INVALIDE" });
  });

  it("checkMistralModel : vrai si le modèle est servi par l'adresse européenne", async () => {
    const f = fakeFetch(() => new Response(JSON.stringify({ data: [{ id: "mistral-small-2603", aliases: ["mistral-small-latest"] }] }), { status: 200 }));
    expect(await checkMistralModel({ apiKey: "k", model: "mistral-small-latest", fetchFn: f.fn })).toBe("OK");
    expect(await checkMistralModel({ apiKey: "k", model: "mistral-small-2603", fetchFn: f.fn })).toBe("OK");
    expect(await checkMistralModel({ apiKey: "k", model: "autre", fetchFn: f.fn })).toBe("ABSENT");
    expect(f.calls[0]!.url).toBe("https://api.eu.mistral.ai/v1/models");
    expect(await checkMistralModel({ apiKey: "k", model: "m", fetchFn: fakeFetch(() => errorResponse(401)).fn })).toBe("ABSENT");
    for (const status of [429, 500, 503]) expect(await checkMistralModel({ apiKey: "k", model: "m", fetchFn: fakeFetch(() => errorResponse(status)).fn })).toBe("INJOIGNABLE");
    expect(await checkMistralModel({ apiKey: "k", model: "m", fetchFn: fakeFetch(() => { throw new TypeError("fetch failed"); }).fn })).toBe("INJOIGNABLE");
  });
});

describe("module Mistral : lecture de document", () => {
  const pdfBytes = new TextEncoder().encode("%PDF-1.4 contenu secret du client");
  const docReq = { pdf: pdfBytes, schemaName: "facture", schema: { type: "object" }, prompt: "consigne", pages: [0, 1, 2] };
  const ocrOk = (annotation: unknown, pages = 2) =>
    new Response(JSON.stringify({ pages: [{ index: 0, markdown: "Jean Client 06 92 12 34 56" }], model: "mistral-ocr-4-1", usage_info: { pages_processed: pages, doc_size_bytes: 33 }, document_annotation: annotation }), { status: 200 });

  it("appelle uniquement https://api.eu.mistral.ai/v1/ocr avec le PDF en ligne et le schéma strict", async () => {
    const f = fakeFetch(() => ocrOk('{"kind":"FACTURE"}'));
    const r = await createMistralDocumentReader({ apiKey: "cle-test", model: "mistral-ocr-4-1", fetchFn: f.fn }).read(docReq);
    expect(r).toEqual({ ok: true, json: { kind: "FACTURE" }, pages: 2 });
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]!.url).toBe("https://api.eu.mistral.ai/v1/ocr");
    expect(f.calls[0]!.init.method).toBe("POST");
    expect((f.calls[0]!.init.headers as Record<string, string>)["authorization"]).toBe("Bearer cle-test");
    expect(JSON.parse(String(f.calls[0]!.init.body))).toEqual({
      model: "mistral-ocr-4-1",
      document: { type: "document_url", document_url: `data:application/pdf;base64,${Buffer.from(pdfBytes).toString("base64")}` },
      pages: [0, 1, 2],
      include_image_base64: false,
      document_annotation_format: { type: "json_schema", json_schema: { name: "facture", schema: { type: "object" }, strict: true } },
      document_annotation_prompt: "consigne",
    });
  });
  it("PDF d'une page : si les pages demandées sont refusées (400/422), un seul nouvel essai avec la page 0", async () => {
    for (const status of [400, 422]) {
      let n = 0;
      const f = fakeFetch(() => (n++ === 0 ? errorResponse(status) : ocrOk('{"kind":"FACTURE"}', 1)));
      const r = await createMistralDocumentReader({ apiKey: "k", model: "m", fetchFn: f.fn }).read(docReq);
      expect(r).toEqual({ ok: true, json: { kind: "FACTURE" }, pages: 1 });
      expect(f.calls.map((c) => JSON.parse(String(c.init.body)).pages)).toEqual([[0, 1, 2], [0]]);
    }
    const twice = fakeFetch(() => errorResponse(400));
    expect(await createMistralDocumentReader({ apiKey: "k", model: "m", fetchFn: twice.fn }).read(docReq)).toEqual({ ok: false, reason: "INDISPONIBLE" });
    expect(twice.calls).toHaveLength(2);
    const busy = fakeFetch(() => errorResponse(429));
    await createMistralDocumentReader({ apiKey: "k", model: "m", fetchFn: busy.fn }).read(docReq);
    expect(busy.calls).toHaveLength(1);
  });
  it("annotation absente ou illisible → REPONSE_INVALIDE, pages comptées", async () => {
    for (const a of [undefined, null, "pas du json", 42]) {
      const f = fakeFetch(() => ocrOk(a, 3));
      expect(await createMistralDocumentReader({ apiKey: "k", model: "mistral-ocr-4-1", fetchFn: f.fn }).read(docReq)).toEqual({ ok: false, reason: "REPONSE_INVALIDE", pages: 3 });
    }
  });
  it("pages absentes → REPONSE_INVALIDE sans pages", async () => {
    const f = fakeFetch(() => new Response(JSON.stringify({ document_annotation: "{}" }), { status: 200 }));
    expect(await createMistralDocumentReader({ apiKey: "k", model: "m", fetchFn: f.fn }).read(docReq)).toEqual({ ok: false, reason: "REPONSE_INVALIDE" });
  });
  it("erreurs (corps jamais lu), réseau et délai → INDISPONIBLE ; corps non JSON → REPONSE_INVALIDE", async () => {
    for (const status of [400, 401, 422, 429, 500, 503]) {
      const f = fakeFetch(() => errorResponse(status));
      expect(await createMistralDocumentReader({ apiKey: "k", model: "m", fetchFn: f.fn }).read(docReq)).toEqual({ ok: false, reason: "INDISPONIBLE" });
    }
    const down = fakeFetch(() => Promise.reject(new Error("réseau")));
    expect(await createMistralDocumentReader({ apiKey: "k", model: "m", fetchFn: down.fn }).read(docReq)).toEqual({ ok: false, reason: "INDISPONIBLE" });
    const slow = fakeFetch((c) => new Promise((_, reject) => c.init.signal?.addEventListener("abort", () => reject(new Error("délai")))));
    expect(await createMistralDocumentReader({ apiKey: "k", model: "m", fetchFn: slow.fn, timeoutMs: 20 }).read(docReq)).toEqual({ ok: false, reason: "INDISPONIBLE" });
    const garbage = fakeFetch(() => new Response("<html>", { status: 200 }));
    expect(await createMistralDocumentReader({ apiKey: "k", model: "m", fetchFn: garbage.fn }).read(docReq)).toEqual({ ok: false, reason: "REPONSE_INVALIDE" });
  });
  it("ne rend jamais le texte des pages et ne journalise rien", async () => {
    const logs: unknown[] = [];
    const orig = { log: console.log, warn: console.warn, error: console.error };
    console.log = console.warn = console.error = (...a: unknown[]) => void logs.push(a);
    try {
      const f = fakeFetch(() => ocrOk('{"kind":"FACTURE"}'));
      const r = await createMistralDocumentReader({ apiKey: "k", model: "m", fetchFn: f.fn }).read(docReq);
      expect(JSON.stringify(r)).not.toContain("Jean Client");
    } finally {
      Object.assign(console, orig);
    }
    expect(logs).toEqual([]);
  });
});
