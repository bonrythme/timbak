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

/** Textes du faux de développement pour les vocaux du terrain (T3.2 étape 2, parcours Playwright). */
export const FAKE_FIELD_TEXTS = {
  termine: "Le chantier est terminé, tout est propre.",
  devis: "Le client demande aussi un devis pour la terrasse.",
  neutre: "Rien de particulier à signaler.",
} as const;

/**
 * Faux de développement pour les vocaux du terrain (`GLADIA_MODE=fake`, worker seulement) : le texte dépend d'une marque
 * glissée dans le son (« TIMBAK:termine », « TIMBAK:devis », « TIMBAK:vide », « TIMBAK:echec »), pas d'un ordre d'arrivée,
 * pour rester stable quand plusieurs parcours tournent en même temps. Sans marque : phrase neutre, qui ne fait aucune carte.
 */
export function createFakeFieldTranscriber(): Transcriber {
  return {
    model: "solaria-3",
    async transcribe(req: TranscribeRequest): Promise<TranscribeResult> {
      if (audioTooLong(req)) return { ok: false, reason: "TROP_LONG" };
      const marker = /TIMBAK:(\w+)/.exec(Buffer.from(req.audio).toString("latin1"))?.[1];
      const audioSeconds = Math.ceil(req.durationSeconds);
      if (marker === "echec") return { ok: false, reason: "REFUS" };
      if (marker === "vide") return { ok: true, text: "", audioSeconds };
      const text = marker === "termine" || marker === "devis" ? FAKE_FIELD_TEXTS[marker] : FAKE_FIELD_TEXTS.neutre;
      return { ok: true, text, audioSeconds };
    },
  };
}
