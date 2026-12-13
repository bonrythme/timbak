import { describe, expect, it } from "vitest";
import { checkMistralModel, createMistralLlm } from "./mistral.js";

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
