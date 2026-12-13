import { audioTooLong, type TranscribeResult, type Transcriber } from "./transcriber.js";

/**
 * Seul point d'entrée vers Gladia (CLAUDE.md §8, ADR-015, ADR-023). Région Europe uniquement (compte et clés propres
 * à la région, hébergement OVHcloud en France). Documentation officielle consultée le 2026-12-13 (eu.docs.gladia.io) :
 *  - `POST /v2/upload` (multipart, champ `audio`) → `audio_url` ;
 *  - `POST /v2/pre-recorded` (`audio_url`, `model`, `language_config`) → 201 `{ id }` ;
 *  - `GET /v2/pre-recorded/{id}` → `status` queued | processing | done | error, texte dans
 *    `result.transcription.full_transcript`, durée facturée dans `result.metadata.billing_time` ;
 *  - `DELETE /v2/pre-recorded/{id}` → 202 : efface tâche, résultat et fichier tout de suite (sinon gardés 3 semaines).
 * La tâche est toujours supprimée chez Gladia, même en cas d'échec. Aucun corps d'erreur lu, aucun contenu journalisé.
 */
const GLADIA_BASE_URL = "https://eu.api.gladia.io";
const MODEL = "solaria-3";
const REQUEST_TIMEOUT_MS = 30_000;
const POLL_EVERY_MS = 2_000;
const POLL_MAX_MS = 120_000;

export function createGladiaTranscriber(o: {
  apiKey: string;
  fetchFn?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Anomalie sans contenu (ex. suppression refusée) : pour le journal d'exploitation. */
  onIssue?: (what: string) => void;
}): Transcriber {
  const fetchFn = o.fetchFn ?? fetch;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = o.now ?? Date.now;
  const headers = { "x-gladia-key": o.apiKey, accept: "application/json" };
  const call = (path: string, init: RequestInit = {}, timeoutMs = REQUEST_TIMEOUT_MS) =>
    fetchFn(`${GLADIA_BASE_URL}${path}`, { ...init, headers: { ...headers, ...(init.headers as Record<string, string> | undefined) }, signal: AbortSignal.timeout(Math.max(1, timeoutMs)) });
  const failure = (status: number): "REFUS" | "INDISPONIBLE" => (status >= 400 && status < 500 && status !== 408 && status !== 429 ? "REFUS" : "INDISPONIBLE");

  async function upload(req: { audio: Uint8Array; mimeType: string }): Promise<{ audioUrl: string } | { reason: "REFUS" | "INDISPONIBLE" }> {
    const form = new FormData();
    form.append("audio", new Blob([req.audio], { type: req.mimeType }), "vocal");
    try {
      const res = await call("/v2/upload", { method: "POST", body: form });
      if (res.status !== 200) return { reason: failure(res.status) };
      const body = (await res.json()) as { audio_url?: unknown };
      return typeof body.audio_url === "string" ? { audioUrl: body.audio_url } : { reason: "INDISPONIBLE" };
    } catch {
      return { reason: "INDISPONIBLE" };
    }
  }

  async function create(audioUrl: string): Promise<{ id: string } | { reason: "REFUS" | "INDISPONIBLE" }> {
    try {
      const res = await call("/v2/pre-recorded", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ audio_url: audioUrl, model: MODEL, language_config: { languages: ["fr"], code_switching: false } }),
      });
      if (res.status !== 201 && res.status !== 200) return { reason: failure(res.status) };
      const body = (await res.json()) as { id?: unknown };
      return typeof body.id === "string" && /^[0-9a-zA-Z-]{1,64}$/.test(body.id) ? { id: body.id } : { reason: "INDISPONIBLE" };
    } catch {
      return { reason: "INDISPONIBLE" };
    }
  }

  async function poll(id: string, announced: number): Promise<TranscribeResult> {
    const deadline = now() + POLL_MAX_MS;
    while (now() < deadline) {
      await sleep(POLL_EVERY_MS);
      let body: { status?: unknown; result?: { metadata?: { billing_time?: unknown }; transcription?: { full_transcript?: unknown } } };
      try {
        // Jamais au-delà du délai total, même si une requête traîne.
        const res = await call(`/v2/pre-recorded/${id}`, {}, Math.min(REQUEST_TIMEOUT_MS, deadline - now()));
        if (res.status !== 200) {
          // Refus net (clé, tâche inconnue) : on s'arrête. Micro-coupure ou surcharge : on réessaie jusqu'au délai.
          if (failure(res.status) === "REFUS") return { ok: false, reason: "REFUS" };
          continue;
        }
        body = (await res.json()) as typeof body;
      } catch {
        continue;
      }
      const billed = body.result?.metadata?.billing_time;
      const audioSeconds = Math.ceil(typeof billed === "number" && billed > 0 ? billed : announced);
      if (body.status === "done") {
        const text = body.result?.transcription?.full_transcript;
        return typeof text === "string" ? { ok: true, text, audioSeconds } : { ok: false, reason: "INDISPONIBLE", audioSeconds };
      }
      if (body.status === "error") return { ok: false, reason: "INDISPONIBLE" };
    }
    return { ok: false, reason: "DELAI" };
  }

  async function remove(id: string): Promise<void> {
    try {
      const res = await call(`/v2/pre-recorded/${id}`, { method: "DELETE" });
      if (res.status !== 202 && res.status !== 200 && res.status !== 204) o.onIssue?.(`suppression Gladia refusée (statut ${res.status})`);
    } catch {
      o.onIssue?.("suppression Gladia impossible (réseau)");
    }
  }

  return {
    model: MODEL,
    async transcribe(req) {
      if (audioTooLong(req)) return { ok: false, reason: "TROP_LONG" };
      const up = await upload(req);
      if ("reason" in up) return { ok: false, reason: up.reason };
      const job = await create(up.audioUrl);
      if ("reason" in job) return { ok: false, reason: job.reason };
      try {
        return await poll(job.id, req.durationSeconds);
      } finally {
        await remove(job.id);
      }
    },
  };
}
