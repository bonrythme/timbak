import {
  claimRouting,
  claimTranscript,
  ensureTranscript,
  listCatalog,
  failExhaustedClaims,
  listOrgsWithVocalWork,
  listVocalsToPurge,
  listVocalsToSweep,
  missions,
  organizations,
  PostgresMediaStore,
  purgeReportContent,
  releaseRouting,
  releaseTranscript,
  saveRouting,
  saveTranscript,
  withOrgContext,
  type Db,
  type MediaStore,
} from "@timbak/db";
import { MAX_FIELD_AI_ATTEMPTS, missionLabel, routingContext, suggestionFromRouting, TRANSCRIBE_RETRY_DELAYS_MS, type RoutingResult } from "@timbak/shared";
import { eq } from "drizzle-orm";
import { meteredTranscriber } from "../ai/metered.js";
import { runAgent } from "../ai/run-agent.js";
import { FIELD_ROUTING, FIELD_TRANSCRIPTION } from "../ai/tasks.js";
import type { Llm } from "../providers/llm.js";
import type { Transcriber } from "../providers/transcriber.js";

/*
 * Tâches de fond des vocaux du terrain (T3.2 étape 2, ADR-040), sans Redis : le runtime BullMQ ne fait que les appeler.
 * 1. `runTranscribe` : vocal → texte (Gladia, Europe), compté, essentiel. 2. `runRouting` : texte → une carte au plus
 * (Mistral, Europe, aucun outil, aucun prix). Les essais et les délais sont en base ; aucune exception ne remonte
 * vers la file (elle ne réessaie jamais d'elle-même). Les journaux ne portent que des identifiants et des codes.
 */
type Log = (event: string, fields?: Record<string, string | number>) => void;

export interface FieldEnqueue {
  transcribe(orgId: string, reportId: string, delayMs?: number): Promise<void>;
  route(orgId: string, reportId: string, delayMs?: number): Promise<void>;
}

export interface FieldAiDeps {
  db: Db;
  now: () => Date;
  transcriber: Transcriber | null;
  llm: Llm | null;
  enqueue: FieldEnqueue;
  store?: MediaStore;
  log?: Log;
  /** Entreprises à parcourir ; par défaut la fonction `fieldjobs_private` (tests : liste fixée). */
  orgs?: () => Promise<string[]>;
}

export interface FieldJob {
  orgId: string;
  reportId: string;
}

const delayFor = (attempts: number) => TRANSCRIBE_RETRY_DELAYS_MS[Math.min(attempts, TRANSCRIBE_RETRY_DELAYS_MS.length) - 1] ?? TRANSCRIBE_RETRY_DELAYS_MS[0];

/** Mise en file sans jamais faire échouer l'appelant : le rattrapage reprendra ce qui n'est pas parti. */
async function safely(log: Log, what: string, job: FieldJob, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
  } catch (e) {
    log("terrain_file_indisponible", { what, orgId: job.orgId, reportId: job.reportId, error: e instanceof Error ? e.name : "inconnue" });
  }
}

export async function runTranscribe(deps: FieldAiDeps, job: FieldJob): Promise<"FAITE" | "REPORTEE" | "ECHEC" | "RIEN"> {
  const log = deps.log ?? (() => {});
  const store = deps.store ?? new PostgresMediaStore();
  if (!deps.transcriber) {
    log("transcription_non_configuree", { orgId: job.orgId });
    return "RIEN";
  }
  const sys = { orgId: job.orgId, role: "SYSTEM" as const };
  const claimed = await withOrgContext(deps.db, sys, async (tx) => {
    await ensureTranscript(tx, job.reportId);
    const c = await claimTranscript(tx, job.reportId, deps.now());
    return c ? { ...c, audio: await store.get(tx, job.reportId) } : null;
  });
  if (!claimed) return "RIEN";
  // Aucune transaction ouverte pendant l'appel au fournisseur.
  const r = claimed.audio
    ? await meteredTranscriber({ db: deps.db, now: deps.now, transcriber: deps.transcriber, log }, { orgId: job.orgId, task: FIELD_TRANSCRIPTION }).transcribe({
        audio: new Uint8Array(claimed.audio),
        mimeType: claimed.mime,
        durationSeconds: Math.max(1, Math.ceil(claimed.durationMs / 1000)),
      })
    : ({ ok: false, reason: "REFUS" } as const);
  if (r.ok) {
    let toRoute: boolean;
    try {
      toRoute = await withOrgContext(deps.db, sys, (tx) => saveTranscript(tx, job.reportId, { text: r.text, audioSeconds: r.audioSeconds }, deps.now()));
    } catch (e) {
      // Jamais de prise laissée « en cours » (revue I3) : nouvel essai après délai, ou échec au dernier.
      const final = claimed.attempts >= MAX_FIELD_AI_ATTEMPTS;
      await withOrgContext(deps.db, sys, (tx) => releaseTranscript(tx, job.reportId, { failure: "INDISPONIBLE", final, retryAt: final ? null : new Date(deps.now().getTime() + delayFor(claimed.attempts)) }));
      throw e;
    }
    if (toRoute) await safely(log, "classer", job, () => deps.enqueue.route(job.orgId, job.reportId));
    return "FAITE";
  }
  // Essentielle : « BUDGET » n'arrive jamais ; traité comme une panne par prudence.
  const reason = r.reason === "BUDGET" ? "INDISPONIBLE" : r.reason;
  const final = reason === "TROP_LONG" || reason === "REFUS" || claimed.attempts >= MAX_FIELD_AI_ATTEMPTS;
  const delay = delayFor(claimed.attempts);
  await withOrgContext(deps.db, sys, (tx) => releaseTranscript(tx, job.reportId, { failure: reason, final, retryAt: final ? null : new Date(deps.now().getTime() + delay) }));
  log(final ? "transcription_echec" : "transcription_reportee", { orgId: job.orgId, reportId: job.reportId, reason, attempts: claimed.attempts });
  if (final) return "ECHEC";
  await safely(log, "transcrire", job, () => deps.enqueue.transcribe(job.orgId, job.reportId, delay));
  return "REPORTEE";
}

export async function runRouting(deps: FieldAiDeps, job: FieldJob): Promise<"CARTE" | "AUCUNE" | "REPORTEE" | "ECHEC" | "RIEN"> {
  const log = deps.log ?? (() => {});
  if (!deps.llm) {
    log("classement_non_configure", { orgId: job.orgId });
    return "RIEN";
  }
  const sys = { orgId: job.orgId, role: "SYSTEM" as const };
  const ready = await withOrgContext(deps.db, sys, async (tx) => {
    const c = await claimRouting(tx, job.reportId, deps.now());
    if (!c) return null;
    const [m] = await tx.select({ title: missions.title, steps: missions.steps }).from(missions).where(eq(missions.id, c.missionId));
    const [o] = await tx.select({ pack: organizations.tradePack }).from(organizations).where(eq(organizations.id, job.orgId));
    const catalog = await listCatalog(tx, { archived: false });
    return { c, m: m!, pack: o?.pack ?? null, catalog };
  });
  if (!ready) return "RIEN";
  const { c } = ready;
  const done = async (s: ReturnType<typeof suggestionFromRouting>) => {
    try {
      await withOrgContext(deps.db, sys, (tx) => saveRouting(tx, c, s));
    } catch (e) {
      const final = c.attempts >= MAX_FIELD_AI_ATTEMPTS;
      await withOrgContext(deps.db, sys, (tx) => releaseRouting(tx, job.reportId, { final, retryAt: final ? null : new Date(deps.now().getTime() + delayFor(c.attempts)) }));
      throw e;
    }
  };
  if (!c.text.trim()) {
    await done(null);
    return "AUCUNE";
  }
  const trusted = routingContext({
    tradeLabel: missionLabel(ready.pack).singular,
    missionTitle: ready.m.title,
    steps: ready.m.steps,
    catalog: ready.catalog.map((i) => ({ id: i.id, label: i.label, unit: i.unit })),
  });
  const r = await runAgent({ db: deps.db, llm: deps.llm, now: deps.now, log: (e, f) => log(e, f) }, { orgId: job.orgId, task: FIELD_ROUTING, trusted, untrusted: [{ origin: "vocal", text: c.text }] });
  if (r.ok) {
    const s = suggestionFromRouting(r.value as RoutingResult, ready.catalog.map((i) => ({ id: i.id, archived: false })));
    await done(s);
    return s ? "CARTE" : "AUCUNE";
  }
  if (r.reason !== "INDISPONIBLE" && r.reason !== "BUDGET") {
    // Réponse hors format : rien d'écrit, pas de nouvel essai ; le texte reste lisible.
    log("classement_incompris", { orgId: job.orgId, reportId: job.reportId, reason: r.reason });
    await done(null);
    return "AUCUNE";
  }
  const final = c.attempts >= MAX_FIELD_AI_ATTEMPTS;
  const delay = delayFor(c.attempts);
  await withOrgContext(deps.db, sys, (tx) => releaseRouting(tx, job.reportId, { final, retryAt: final ? null : new Date(deps.now().getTime() + delay) }));
  log(final ? "classement_echec" : "classement_reporte", { orgId: job.orgId, reportId: job.reportId, attempts: c.attempts });
  if (final) return "ECHEC";
  await safely(log, "classer", job, () => deps.enqueue.route(job.orgId, job.reportId, delay));
  return "REPORTEE";
}

/** Rattrapage (toutes les 5 min) : remet en file ce qu'une panne a laissé, délais respectés. */
export async function runFieldSweep(deps: FieldAiDeps): Promise<{ orgs: number; queued: number }> {
  const log = deps.log ?? (() => {});
  const orgs = await (deps.orgs ?? (() => listOrgsWithVocalWork(deps.db, deps.now())))();
  let queued = 0;
  for (const orgId of orgs) {
    try {
      const w = await withOrgContext(deps.db, { orgId, role: "SYSTEM" }, async (tx) => {
        await failExhaustedClaims(tx, deps.now());
        return listVocalsToSweep(tx, deps.now());
      });
      // Fournisseur non configuré : rien à remettre en file (revue M2).
      if (!deps.transcriber) w.transcribe = [];
      if (!deps.llm) w.route = [];
      for (const reportId of w.transcribe) {
        await deps.enqueue.transcribe(orgId, reportId);
        queued++;
      }
      for (const reportId of w.route) {
        await deps.enqueue.route(orgId, reportId);
        queued++;
      }
    } catch (e) {
      log("rattrapage_en_erreur", { orgId, error: e instanceof Error ? e.name : "inconnue" });
    }
  }
  return { orgs: orgs.length, queued };
}

/** Purge (chaque jour) : octets des vocaux mis par écrit depuis plus de 90 jours effacés, texte et ligne gardés. */
export async function runVocalPurge(deps: Pick<FieldAiDeps, "db" | "now" | "store" | "log" | "orgs">): Promise<{ purged: number }> {
  const log = deps.log ?? (() => {});
  const store = deps.store ?? new PostgresMediaStore();
  const orgs = await (deps.orgs ?? (() => listOrgsWithVocalWork(deps.db, deps.now())))();
  let purged = 0;
  for (const orgId of orgs) {
    try {
      const sys = { orgId, role: "SYSTEM" as const };
      const ids = await withOrgContext(deps.db, sys, (tx) => listVocalsToPurge(tx, deps.now()));
      for (const id of ids) {
        if (await withOrgContext(deps.db, sys, (tx) => purgeReportContent(tx, id, deps.now(), store))) purged++;
      }
    } catch (e) {
      log("purge_en_erreur", { orgId, error: e instanceof Error ? e.name : "inconnue" });
    }
  }
  return { purged };
}
