import { useEffect, useRef, useState } from "react";

/** Durée maximale d'une dictée (la transcription refuse au-delà). */
export const MAX_RECORDING_SECONDS = 300;
const TYPES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus", "audio/ogg"];

export type RecorderState = "idle" | "recording" | "denied" | "unsupported";
export interface Recording {
  blob: Blob;
  seconds: number;
  /** Durée en millisecondes, bornée au maximum (vocal terrain : 120 000, T3.1). */
  ms: number;
}

/**
 * Micro de l'appareil par l'interface standard du navigateur (`MediaRecorder`), sans dépendance : Chrome et Android
 * enregistrent en webm, Safari et iOS en mp4. Arrêt automatique à 5 minutes (ou `maxSeconds`). Rien n'est gardé après l'envoi.
 */
export function useRecorder(onAutoStop: (r: Recording) => void, maxSeconds: number = MAX_RECORDING_SECONDS) {
  const [state, setState] = useState<RecorderState>(() => (typeof MediaRecorder === "undefined" || !navigator.mediaDevices ? "unsupported" : "idle"));
  const [seconds, setSeconds] = useState(0);
  const rec = useRef<{ recorder: MediaRecorder; stream: MediaStream; chunks: Blob[]; startedAt: number; timer: ReturnType<typeof setInterval>; done?: (r: Recording) => void } | null>(null);

  function release() {
    const r = rec.current;
    if (!r) return;
    clearInterval(r.timer);
    r.stream.getTracks().forEach((t) => t.stop());
    rec.current = null;
  }
  useEffect(() => release, []);

  async function start() {
    if (state === "unsupported" || rec.current) return;
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      setState("denied");
      return;
    }
    const mimeType = TYPES.find((t) => MediaRecorder.isTypeSupported(t));
    const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    const chunks: Blob[] = [];
    const startedAt = Date.now();
    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    };
    recorder.onstop = () => {
      const r = rec.current;
      const ms = Math.max(1, Math.min(maxSeconds * 1000, Date.now() - startedAt));
      const secs = Math.max(1, Math.min(maxSeconds, Math.round(ms / 1000)));
      const blob = new Blob(chunks, { type: (recorder.mimeType || mimeType || "audio/webm").split(";")[0] ?? "audio/webm" });
      const done = r?.done ?? onAutoStop;
      release();
      setState("idle");
      done({ blob, seconds: secs, ms });
    };
    const timer = setInterval(() => {
      const s = Math.floor((Date.now() - startedAt) / 1000);
      setSeconds(s);
      if (s >= maxSeconds && recorder.state === "recording") recorder.stop();
    }, 250);
    rec.current = { recorder, stream, chunks, startedAt, timer };
    setSeconds(0);
    setState("recording");
    recorder.start(1000);
  }

  function stop(): Promise<Recording> {
    return new Promise((resolve) => {
      const r = rec.current;
      if (!r || r.recorder.state !== "recording") return;
      r.done = resolve;
      r.recorder.stop();
    });
  }

  return { state, seconds, start, stop };
}

/** 75 → « 1:15 ». */
export function clock(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
