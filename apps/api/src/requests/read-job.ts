import {
  bumpDailyCount,
  claimReading,
  finishReading,
  listCatalog,
  listOrgsWithRequestReading,
  orgTerritory,
  requestsToRead,
  saveWished,
  withOrgContext,
  type Db,
  type Tx,
} from "@timbak/db";
import { localDate, requestReadingSchema, wishedWindow, type RequestReading } from "@timbak/shared";
import { z } from "zod";
import { runAgent } from "../ai/run-agent.js";
import { REQUEST_READING } from "../ai/tasks.js";
import type { Llm } from "../providers/llm.js";
import { evaluateRequest } from "./evaluate.js";
import type { RequestEnqueue } from "./jobs.js";

/*
 * Lecture d'une demande par l'assistant (T4.1 étape 2, ADR-045), sans Redis : le runtime BullMQ ne fait que l'appeler.
 * Une prise atomique (`claimReading`, verrou EN_COURS) garantit qu'une lecture, le rattrapage et un double clic ne
 * déclenchent jamais deux appels. Aucune transaction ouverte pendant l'appel ; aucun contenu dans les journaux.
 */
type Log = (event: string, fields?: Record<string, string | number>) => void;

/** Lectures automatiques par entreprise et par jour (lien + email + collé). */
export const READING_DAILY_MAX = 20;
export const MAX_READ_ATTEMPTS = 3;
/** Une prise EN_COURS plus vieille que ceci est abandonnée (reprise permise) ; même délai avant rattrapage. */
export const READ_STALE_MS = 5 * 60_000;
const RETRY_DELAYS_MS = [5 * 60_000, 30 * 60_000];

export interface RequestReadDeps {
  db: Db;
  now: () => Date;
  llm: Llm | null;
  log?: Log;
  /** Entreprises à parcourir au rattrapage ; par défaut `orgs_with_request_work` (tests : liste fixée). */
  orgs?: () => Promise<string[]>;
}

export type ReadOutcome = "LUE" | "A_LIRE_VOUS_MEME" | "DEJA" | "ECHEC";

/** Coordonnées proposées par l'assistant : bornées et nettoyées ; une adresse email douteuse est écartée. */
function proposedContact(c: RequestReading["contact"]) {
  const email = c.email?.trim().toLowerCase() || null;
  return {
    name: c.name?.trim() || null,
    email: email && z.email().safeParse(email).success ? email : null,
    phone: c.phone?.trim() || null,
    address: c.address?.trim() || null,
  };
}

export async function runRequestReading(deps: RequestReadDeps, job: { orgId: string; requestId: string; manual?: boolean }): Promise<ReadOutcome> {
  const log = deps.log ?? (() => {});
  const sys = { orgId: job.orgId, role: "SYSTEM" as const };
  const manual = job.manual === true;
  const ready = await withOrgContext(deps.db, sys, async (tx) => {
    const r = await claimReading(tx, job.requestId, deps.now(), { staleMs: READ_STALE_MS, manual });
    if (!r) return null;
    const today = localDate(deps.now(), await orgTerritory(tx));
    // Assistant absent, essais épuisés (reprises comprises), ou plafond du jour atteint (lecture automatique,
    // premier essai seulement) : à lire soi-même.
    if (!deps.llm || (!manual && r.readAttempts >= MAX_READ_ATTEMPTS) || (!manual && r.readAttempts === 0 && !(await bumpDailyCount(tx, today, "reading", READING_DAILY_MAX)))) {
      await finishReading(tx, r.id, { kind: "A_LIRE_VOUS_MEME" });
      return { skip: true as const };
    }
    const catalog = await listCatalog(tx, { archived: false });
    return { skip: false as const, r, today, receivedDay: localDate(r.receivedAt, await orgTerritory(tx)), catalog };
  });
  if (!ready) return "DEJA";
  if (ready.skip || !deps.llm) {
    log("demande_a_lire_vous_meme", { orgId: job.orgId, requestId: job.requestId });
    return "A_LIRE_VOUS_MEME";
  }
  const claimed = ready.r;
  const receivedDay = ready.receivedDay;
  // Contexte de confiance : le catalogue sans aucun prix, et la date du jour pour lire « jeudi prochain ».
  const trusted = [`Date du jour : ${ready.today}.`, "Catalogue :", ...ready.catalog.map((i) => `${i.id} | ${i.label} | ${i.unit}`)].join("\n");
  const r = await runAgent({ db: deps.db, llm: deps.llm, now: deps.now, log: (e, f) => log(e, f) }, { orgId: job.orgId, task: REQUEST_READING, trusted, untrusted: [{ origin: "demande", text: claimed.wanted }] });
  // Caractères de contrôle retirés : PostgreSQL refuse le caractère nul, et rien d'invisible ne doit s'afficher.
  const parsed = r.ok ? requestReadingSchema.safeParse(withoutControlChars(r.value)) : null;
  try {
    return await withOrgContext(deps.db, sys, writeReading);
  } catch (e) {
    // Écriture impossible après l'appel : l'échec est compté dans une transaction neuve, la demande ne reste jamais
    // « en cours » (sinon le rattrapage rappellerait l'assistant sans fin).
    log("demande_lecture_ecriture_erreur", { orgId: job.orgId, requestId: job.requestId, error: e instanceof Error ? e.name : "inconnue" });
    const attempts = claimed.readAttempts + 1;
    await withOrgContext(deps.db, sys, (tx) => finishReading(tx, job.requestId, { kind: "ECHEC", nextRetryAt: retryAt(attempts), maxAttempts: MAX_READ_ATTEMPTS }));
    return attempts >= MAX_READ_ATTEMPTS ? "A_LIRE_VOUS_MEME" : "ECHEC";
  }

  function retryAt(attempts: number): Date {
    const delay = RETRY_DELAYS_MS[Math.min(attempts, RETRY_DELAYS_MS.length) - 1] ?? READ_STALE_MS;
    return new Date(deps.now().getTime() + delay);
  }

  async function writeReading(tx: Tx): Promise<ReadOutcome> {
    if (parsed?.success) {
      const reading = parsed.data;
      await finishReading(tx, job.requestId, { kind: "LUE", reading, contact: proposedContact(reading.contact) });
      if (reading.wished && claimed.source !== "LIEN") await saveWished(tx, job.requestId, wishedWindow({ kind: reading.wished.kind, date: reading.wished.date }, receivedDay));
      await evaluateRequest(tx, job.requestId, deps.now());
      return "LUE";
    }
    if (!r.ok && r.reason === "BUDGET") {
      await finishReading(tx, job.requestId, { kind: "A_LIRE_VOUS_MEME" });
      log("demande_budget_atteint", { orgId: job.orgId, requestId: job.requestId });
      return "A_LIRE_VOUS_MEME";
    }
    const attempts = claimed.readAttempts + 1;
    await finishReading(tx, job.requestId, { kind: "ECHEC", nextRetryAt: retryAt(attempts), maxAttempts: MAX_READ_ATTEMPTS });
    log("demande_lecture_echec", { orgId: job.orgId, requestId: job.requestId, attempts, reason: r.ok ? "REPONSE_INVALIDE" : r.reason });
    return attempts >= MAX_READ_ATTEMPTS ? "A_LIRE_VOUS_MEME" : "ECHEC";
  }
}

/** Retire les caractères de contrôle (sauf retour à la ligne et tabulation) de toutes les chaînes d'une valeur. */
export function withoutControlChars(v: unknown): unknown {
  // eslint-disable-next-line no-control-regex
  if (typeof v === "string") return v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
  if (Array.isArray(v)) return v.map(withoutControlChars);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, withoutControlChars(x)]));
  return v;
}

/**
 * Rattrapage (toutes les 5 min) : remet en file les demandes restées à lire (file coupée, panne, prise abandonnée). Ne
 * parcourt que les entreprises qui ont une lecture due (T4.2, `orgs_with_request_reading`).
 */
export async function catchUpRequests(deps: RequestReadDeps & { enqueue: RequestEnqueue }): Promise<{ orgs: number; queued: number }> {
  const log = deps.log ?? (() => {});
  const orgs = await (deps.orgs ?? (() => listOrgsWithRequestReading(deps.db, deps.now())))();
  let queued = 0;
  for (const orgId of orgs) {
    try {
      const ids = await withOrgContext(deps.db, { orgId, role: "SYSTEM" }, (tx) => requestsToRead(tx, deps.now(), { olderMs: READ_STALE_MS, staleMs: READ_STALE_MS, limit: 50 }));
      for (const requestId of ids) {
        await deps.enqueue({ orgId, requestId });
        queued++;
      }
    } catch (e) {
      log("demandes_rattrapage_erreur", { orgId, error: e instanceof Error ? e.name : "inconnue" });
    }
  }
  return { orgs: orgs.length, queued };
}
