import { addDays, localDate, type Territory } from "@timbak/shared";
import { listCalendarSources, listOrgsWithCalendars, markCalendarFailure, orgTerritory, replaceBusy, sourceForRefresh, withOrgContext, type CalendarError, type Db } from "@timbak/db";
import { openToken } from "../crypto/seal.js";
import { fetchIcs, normalizeCalendarUrl, type FetchIcsDeps } from "./fetch-ics.js";
import { parseBusy } from "./parse-busy.js";
import type { ParseOutcome } from "./parse-isolated.js";

/*
 * Lecture d'un agenda (T4.1, ADR-044) : adresse ouverte en mémoire le temps de la lecture, jamais journalisée ni
 * renvoyée ; réseau hors de toute transaction ; copie remplacée en entier si la lecture réussit, sinon l'ancienne
 * reste et l'erreur est notée par un code court. Fenêtre : d'hier à +120 jours (heure du territoire).
 */
export type IcsFetcher = (url: URL) => Promise<{ ok: true; text: string } | { ok: false; error: CalendarError }>;

export interface RefreshDeps {
  db: Db;
  urlKey: Buffer;
  fetcher: IcsFetcher;
  now: () => Date;
  /** Lecture du fichier ; le worker passe `parseInWorker` (fil arrêté au-delà du temps permis). Absent : sur place. */
  parse?: (ics: string, window: { from: Date; to: Date }, territory: Territory) => Promise<ParseOutcome>;
}

/** Lecteur réel (garde anti-détournement). */
export function liveFetcher(o: FetchIcsDeps = {}): IcsFetcher {
  return (url) => fetchIcs(url, o);
}

/**
 * Agenda simulé (`CALENDAR_MODE=fake`, développement et tests de bout en bout ; refusé en production) : aucune sortie
 * réseau ; un rendez-vous « privé » de 10 h à 11 h (heure du territoire) le lendemain du jour où il est lu.
 */
export function fakeFetcher(now: () => Date): IcsFetcher {
  return async () => {
    const day = addDays(localDate(now(), "FR_METRO"), 1).replaceAll("-", "");
    const text = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Timbak//Agenda simulé//FR", "BEGIN:VEVENT", "UID:simule-1@timbak.local", `DTSTART:${day}T100000`, `DTEND:${day}T110000`, "SUMMARY:Rendez-vous privé", "END:VEVENT", "END:VCALENDAR", ""].join("\r\n");
    return { ok: true, text };
  };
}

export const WINDOW_PAST_DAYS = 1;
export const WINDOW_FUTURE_DAYS = 120;

export type RefreshOutcome = "LU" | "INTROUVABLE" | CalendarError;

export async function refreshCalendar(deps: RefreshDeps, orgId: string, sourceId: string): Promise<RefreshOutcome> {
  const ctx = { orgId, role: "SYSTEM" as const };
  const now = deps.now();
  const src = await withOrgContext(deps.db, ctx, async (tx) => {
    const s = await sourceForRefresh(tx, sourceId);
    return s ? { ...s, territory: await orgTerritory(tx) } : null;
  });
  if (!src) return "INTROUVABLE";
  const fail = async (error: CalendarError): Promise<RefreshOutcome> => {
    await withOrgContext(deps.db, ctx, (tx) => markCalendarFailure(tx, sourceId, error, deps.now()));
    return error;
  };
  const plain = openToken(src.urlSealed, deps.urlKey, orgId);
  if (plain === null) return fail("CLE");
  const checked = normalizeCalendarUrl(plain);
  if ("error" in checked) return fail("ADRESSE_REFUSEE");
  const got = await deps.fetcher(checked.url);
  if (!got.ok) return fail(got.error);
  const today = localDate(now, src.territory);
  const window = { from: new Date(`${addDays(today, -WINDOW_PAST_DAYS)}T00:00:00Z`), to: new Date(`${addDays(today, WINDOW_FUTURE_DAYS + 1)}T00:00:00Z`) };
  const parsed = deps.parse ? await deps.parse(got.text, window, src.territory) : parseBusy(got.text, window, src.territory);
  if (!parsed.ok) return fail(parsed.error);
  const done = await withOrgContext(deps.db, ctx, (tx) => replaceBusy(tx, sourceId, parsed.busy, { now: deps.now(), truncated: parsed.truncated }));
  return done ? "LU" : "INTROUVABLE";
}

/** Passage de toutes les entreprises ayant un agenda (tâche répétée toutes les 15 minutes). */
export async function refreshAllCalendars(deps: RefreshDeps, enqueue: (orgId: string, sourceId: string) => Promise<void>): Promise<number> {
  let n = 0;
  for (const orgId of await listOrgsWithCalendars(deps.db)) {
    const ids = await withOrgContext(deps.db, { orgId, role: "SYSTEM" }, (tx) => listCalendarSources(tx));
    for (const s of ids) {
      await enqueue(orgId, s.id);
      n++;
    }
  }
  return n;
}
