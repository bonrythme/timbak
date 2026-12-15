import { Worker } from "node:worker_threads";
import type { Territory } from "@timbak/shared";
import { MAX_PARSE_MS, type ParseBusyResult } from "./parse-busy.js";

/*
 * Lecture d'un agenda dans un fil à part (relecture Fable, ajustement 3 de Nicolas) : le travail interne d'ical.js
 * échappe aux plafonds comptés par `parseBusy`. Seule borne sûre : arrêter le fil (`terminate`) au-delà du temps
 * permis, mémoire du fil limitée. Le reste du processus (envois validés, relances, remontées) n'est jamais bloqué.
 * Utilisé par le worker (lancé par tsx, qui sait charger ce fichier TypeScript) ; les tests appellent `parseBusy`.
 */
export type ParseOutcome = ParseBusyResult | { ok: false; error: "TROP_LENT" };

export function parseInWorker(ics: string, window: { from: Date; to: Date }, territory: Territory, timeoutMs = MAX_PARSE_MS + 2_000): Promise<ParseOutcome> {
  return new Promise((resolve) => {
    const w = new Worker(new URL("./parse-thread.ts", import.meta.url), {
      workerData: { ics, from: window.from.getTime(), to: window.to.getTime(), territory },
      resourceLimits: { maxOldGenerationSizeMb: 256 },
    });
    let done = false;
    const finish = (r: ParseOutcome) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      void w.terminate();
      resolve(r);
    };
    const timer = setTimeout(() => finish({ ok: false, error: "TROP_LENT" }), timeoutMs);
    w.once("message", (m: ParseBusyResult) => finish(m));
    w.once("error", () => finish({ ok: false, error: "ILLISIBLE" }));
    w.once("exit", () => finish({ ok: false, error: "ILLISIBLE" }));
  });
}
