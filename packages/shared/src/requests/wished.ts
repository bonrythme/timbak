import { addDays } from "../dates/local-date.js";

/* Période souhaitée par le client (T4.1 étape 2, ADR-045) : calculée une fois, le jour de la réception. */
export const WISHED_KINDS = ["ASAP", "SEMAINE", "MOIS", "DATE"] as const;
export type WishedKind = (typeof WISHED_KINDS)[number];

const ASAP_DAYS = 14;
const MAX_AHEAD_DAYS = 366;

export function wishedWindow(w: { kind: WishedKind; date?: string | null }, receivedDay: string): { kind: WishedKind; date: string | null; from: string; to: string } {
  const asap = { kind: "ASAP" as const, date: null, from: receivedDay, to: addDays(receivedDay, ASAP_DAYS) };
  switch (w.kind) {
    case "ASAP":
      return asap;
    case "SEMAINE": {
      const dow = new Date(`${receivedDay}T00:00:00Z`).getUTCDay();
      return { kind: "SEMAINE", date: null, from: receivedDay, to: addDays(receivedDay, (7 - dow) % 7) };
    }
    case "MOIS": {
      const d = new Date(`${receivedDay}T00:00:00Z`);
      const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
      return { kind: "MOIS", date: null, from: receivedDay, to: last };
    }
    case "DATE": {
      const date = w.date ?? null;
      if (!date || date < receivedDay || date > addDays(receivedDay, MAX_AHEAD_DAYS)) return asap;
      return { kind: "DATE", date, from: date, to: date };
    }
  }
}
