import { parentPort, workerData } from "node:worker_threads";
import type { Territory } from "@timbak/shared";
import { parseBusy } from "./parse-busy.js";

/* Fil de lecture d'un agenda (relecture Fable) : lancé par `parseInWorker`, arrêté de force s'il dépasse son temps. */
const d = workerData as { ics: string; from: number; to: number; territory: Territory };
parentPort?.postMessage(parseBusy(d.ics, { from: new Date(d.from), to: new Date(d.to) }, d.territory));
