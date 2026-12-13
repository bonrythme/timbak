/** Interface neutre de transcription de la voix (T1.3, ADR-023) : le reste du code ne connaît pas le fournisseur. */
export interface TranscribeRequest {
  audio: Uint8Array;
  mimeType: string;
  /** Durée annoncée par l'appareil (secondes) : sert au refus avant envoi et au compteur si le fournisseur ne la donne pas. */
  durationSeconds: number;
}
export type TranscribeResult =
  | { ok: true; text: string; audioSeconds: number }
  | { ok: false; reason: "TROP_LONG" | "REFUS" | "INDISPONIBLE" | "DELAI"; audioSeconds?: number };

export interface Transcriber {
  model: string;
  transcribe(req: TranscribeRequest): Promise<TranscribeResult>;
}

export const MAX_AUDIO_BYTES = 10 * 1024 * 1024;
export const MAX_AUDIO_SECONDS = 300;

export function audioTooLong(req: TranscribeRequest): boolean {
  return req.audio.byteLength > MAX_AUDIO_BYTES || !(req.durationSeconds > 0) || req.durationSeconds > MAX_AUDIO_SECONDS;
}

/** Fausse transcription (tests et `GLADIA_MODE=fake`). */
export function createFakeTranscriber(text = "Transcription simulée."): Transcriber & { calls: number } {
  const t = {
    model: "solaria-3",
    calls: 0,
    async transcribe(req: TranscribeRequest): Promise<TranscribeResult> {
      if (audioTooLong(req)) return { ok: false, reason: "TROP_LONG" };
      t.calls++;
      return { ok: true, text, audioSeconds: Math.ceil(req.durationSeconds) };
    },
  };
  return t;
}
