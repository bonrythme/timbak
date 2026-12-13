import { describe, expect, it } from "vitest";
import { createGladiaTranscriber } from "./gladia.js";

type Call = { method: string; url: string; init: RequestInit };
function errorResponse(status: number): Response {
  const r = new Response(null, { status });
  for (const m of ["text", "json", "arrayBuffer", "blob"] as const) Object.defineProperty(r, m, { value: () => { throw new Error("corps d'erreur lu"); } });
  return r;
}
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const JOB = "11111111-1111-4111-8111-111111111111";

/** Gladia simulé : chaque étape peut être remplacée. */
function gladia(over: Partial<Record<"upload" | "create" | "get" | "delete", (n: number) => Response>> = {}) {
  const calls: Call[] = [];
  let gets = 0;
  const fn = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    const method = init?.method ?? "GET";
    calls.push({ method, url: u, init: init ?? {} });
    if (method === "POST" && u.endsWith("/v2/upload")) return (over.upload ?? (() => json(200, { audio_url: "https://eu.api.gladia.io/file/x", audio_metadata: { audio_duration: null } })))(0);
    if (method === "POST" && u.endsWith("/v2/pre-recorded")) return (over.create ?? (() => json(201, { id: JOB, result_url: "x" })))(0);
    if (method === "GET") {
      gets++;
      return (over.get ?? ((n) => (n < 2 ? json(200, { status: "processing" }) : json(200, { status: "done", result: { metadata: { audio_duration: 29.4, billing_time: 29.4 }, transcription: { full_transcript: "Il manque deux sacs de ciment." } } }))))(gets);
    }
    if (method === "DELETE") return (over.delete ?? (() => new Response(null, { status: 202 })))(0);
    throw new Error(`appel inattendu ${method} ${u}`);
  }) as typeof fetch;
  let t = 0;
  const now = () => t;
  const sleep = async (ms: number) => { t += ms; };
  return { fn, calls, now, sleep };
}
const audio = { audio: new Uint8Array(1000), mimeType: "audio/webm", durationSeconds: 29.4 };
const make = (g: ReturnType<typeof gladia>) => createGladiaTranscriber({ apiKey: "cle-g", fetchFn: g.fn, sleep: g.sleep, now: g.now });

describe("module Gladia", () => {
  it("uniquement https://eu.api.gladia.io, en-tête x-gladia-key, ordre upload → create → get → delete", async () => {
    const g = gladia();
    expect(await make(g).transcribe(audio)).toEqual({ ok: true, text: "Il manque deux sacs de ciment.", audioSeconds: 30 });
    expect(g.calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "POST https://eu.api.gladia.io/v2/upload",
      "POST https://eu.api.gladia.io/v2/pre-recorded",
      `GET https://eu.api.gladia.io/v2/pre-recorded/${JOB}`,
      `GET https://eu.api.gladia.io/v2/pre-recorded/${JOB}`,
      `DELETE https://eu.api.gladia.io/v2/pre-recorded/${JOB}`,
    ]);
    for (const c of g.calls) expect((c.init.headers as Record<string, string>)["x-gladia-key"]).toBe("cle-g");
    expect(g.calls[0]!.init.body).toBeInstanceOf(FormData);
    expect(JSON.parse(String(g.calls[1]!.init.body))).toEqual({ audio_url: "https://eu.api.gladia.io/file/x", model: "solaria-3", language_config: { languages: ["fr"], code_switching: false } });
  });

  it("suppression même en échec : erreur de lecture, statut error, délai dépassé", async () => {
    const cases: [Partial<Record<"get", (n: number) => Response>>, string][] = [
      [{ get: () => errorResponse(500) }, "DELAI"],
      [{ get: () => errorResponse(401) }, "REFUS"],
      [{ get: () => json(200, { status: "error", error_code: 500 }) }, "INDISPONIBLE"],
      [{ get: () => json(200, { status: "processing" }) }, "DELAI"],
    ];
    for (const [over, reason] of cases) {
      const g = gladia(over);
      const r = await make(g).transcribe(audio);
      expect(r.ok).toBe(false);
      expect(r).toMatchObject({ reason });
      expect("text" in r).toBe(false);
      expect(g.calls.at(-1)!.method).toBe("DELETE");
    }
  });

  it("le délai de 120 s est tenu (lecture toutes les 2 s)", async () => {
    const g = gladia({ get: () => json(200, { status: "queued" }) });
    await make(g).transcribe(audio);
    const gets = g.calls.filter((c) => c.method === "GET").length;
    expect(gets).toBeGreaterThanOrEqual(59);
    expect(gets).toBeLessThanOrEqual(61);
  });

  it("audio > 10 Mo ou > 300 s → TROP_LONG sans aucun appel", async () => {
    for (const req of [{ ...audio, audio: new Uint8Array(10 * 1024 * 1024 + 1) }, { ...audio, durationSeconds: 301 }, { ...audio, durationSeconds: 0 }]) {
      const g = gladia();
      expect(await make(g).transcribe(req)).toEqual({ ok: false, reason: "TROP_LONG" });
      expect(g.calls).toHaveLength(0);
    }
  });

  it("durée facturée : billing_time de Gladia, sinon durée annoncée, arrondie au supérieur", async () => {
    const g = gladia({ get: () => json(200, { status: "done", result: { transcription: { full_transcript: "ok" } } }) });
    expect(await make(g).transcribe({ ...audio, durationSeconds: 12.2 })).toEqual({ ok: true, text: "ok", audioSeconds: 13 });
  });

  it("refus à l'envoi : aucune tâche créée, corps d'erreur jamais lu ; refus de création : aucune suppression à faire", async () => {
    const g1 = gladia({ upload: () => errorResponse(401) });
    expect(await make(g1).transcribe(audio)).toEqual({ ok: false, reason: "REFUS" });
    expect(g1.calls).toHaveLength(1);
    const g2 = gladia({ create: () => errorResponse(503) });
    expect(await make(g2).transcribe(audio)).toEqual({ ok: false, reason: "INDISPONIBLE" });
    expect(g2.calls.map((c) => c.method)).toEqual(["POST", "POST"]);
  });

  it("une suppression qui échoue ne change pas le résultat et ne lève pas", async () => {
    const g = gladia({ delete: () => errorResponse(500) });
    expect((await make(g).transcribe(audio)).ok).toBe(true);
  });
  it("une micro-coupure pendant l'attente ne perd pas le vocal (on réessaie jusqu'au délai)", async () => {
    const g = gladia({ get: (n) => (n === 1 ? errorResponse(502) : n === 2 ? json(200, { status: "processing" }) : json(200, { status: "done", result: { transcription: { full_transcript: "ok" } } })) });
    expect(await make(g).transcribe(audio)).toMatchObject({ ok: true, text: "ok" });
  });
});
