import { MAX_ATTEMPTS, classifyFailure, correctedIso, retryDelayMs, type FieldReportDTO, type QuoteDetailDto } from "@timbak/shared";
import { ApiError } from "../api/client.js";
import type { LocalDraft, OutboxItem, ScopedStore } from "./store.js";

/*
 * T3.2 (ADR-039) — moteur de synchronisation unique : la file des remontées (par heure de prise),
 * puis les brouillons de devis (par heure de modification). Un seul passage à la fois.
 */

export interface SyncApi {
  sendReport(missionId: string, r: { id: string; blob: Blob; capturedAt: string; durationMs: number | null }, signal?: AbortSignal): Promise<FieldReportDTO>;
  /** POST /quotes (création idempotente) ou PUT /quotes/:id, avec l'heure corrigée et la version vue. */
  syncQuote(d: LocalDraft, editedAt: string, signal?: AbortSignal): Promise<QuoteDetailDto>;
  /** Écart d'horloge connu (serveur − appareil), ou null. */
  clockOffset(): number | null;
}

export interface SyncEngine {
  run(): Promise<void>;
  /** Demande un passage bientôt (retour du réseau, nouvelle prise, retour au premier plan). */
  kick(): void;
  /** Retour du réseau : ce qui attendait son prochain essai repart tout de suite (la pause d'un 429 reste). */
  resume(): void;
  stop(): void;
}

/** Codes de refus d'un brouillon qui donnent une copie : la version de l'appareil n'est jamais perdue. */
const COPY_CODES = new Set(["VERSION_PLUS_RECENTE", "PAS_UN_BROUILLON"]);
const PAUSE_DEFAULT_MS = 60_000;
const PERIOD_MS = 30_000;

/** Réponse du serveur sur un brouillon : ce qui a été tapé pendant l'envoi reste à envoyer. */
export function mergeServerReply(current: LocalDraft, sent: LocalDraft, q: Pick<QuoteDetailDto, "id" | "editedAt">): LocalDraft {
  const unchanged = current.editedAtLocal === sent.editedAtLocal;
  return {
    ...current,
    quoteId: q.id,
    baseEditedAt: q.editedAt,
    attempts: 0,
    nextTryAt: 0,
    problem: current.copyOf ? current.problem : null,
    dirty: !unchanged,
    state: unchanged ? "SYNCHRONISE" : "A_SYNCHRONISER",
  };
}

type Outcome = "SUITE" | "STOP";

export function createSyncEngine(o: {
  store: ScopedStore;
  api: SyncApi;
  now?: () => number;
  onChange: () => void;
  onSession: () => void;
  /** false : pas de minuterie (tests). */
  schedule?: boolean;
  newId?: () => string;
  /** Réseau présent d'après l'appareil ; sans réseau, aucun essai n'est tenté ni compté. */
  isOnline?: () => boolean;
}): SyncEngine {
  const isOnline = o.isOnline ?? (() => (globalThis.navigator as { onLine?: boolean } | undefined)?.onLine !== false);
  let forceDue = false;
  // Arrêt (déconnexion, autre personne) : l'envoi en cours est interrompu, rien d'autre ne part (revue I5).
  const halt = new AbortController();
  const now = o.now ?? Date.now;
  const newId = o.newId ?? (() => crypto.randomUUID());
  let running: Promise<void> | null = null;
  let pausedUntil = 0;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  /** Échec d'un élément : ce qu'il devient, et si le passage continue. */
  function onFailure<T extends { attempts: number; nextTryAt: number; problem: string | null }>(
    e: unknown,
    cur: T,
  ): { patch: Partial<T>; outcome: Outcome; definitive: string | null } {
    const status = e instanceof ApiError ? e.status : 0;
    const code = e instanceof ApiError ? e.code : "RESEAU";
    // Arrêté volontairement : ni essai compté, ni session signalée ; l'élément attend la prochaine ouverture.
    if (stopped) return { patch: {} as Partial<T>, outcome: "STOP", definitive: null };
    const kind = classifyFailure(status);
    if (kind === "SESSION") {
      o.onSession();
      return { patch: {} as Partial<T>, outcome: "STOP", definitive: null };
    }
    if (kind === "PAUSE") {
      // Trop d'envois en une heure : pas un échec de l'élément, on attend l'heure indiquée.
      pausedUntil = now() + (e instanceof ApiError && e.retryAfterMs ? e.retryAfterMs : PAUSE_DEFAULT_MS);
      return { patch: {} as Partial<T>, outcome: "STOP", definitive: null };
    }
    if (kind === "DEFINITIF") return { patch: { problem: code } as Partial<T>, outcome: "SUITE", definitive: code };
    const attempts = cur.attempts + 1;
    if (attempts >= MAX_ATTEMPTS) return { patch: { attempts, problem: "TOUJOURS_PAS_PARTI" } as Partial<T>, outcome: "SUITE", definitive: "TOUJOURS_PAS_PARTI" };
    return { patch: { attempts, nextTryAt: now() + retryDelayMs(attempts), problem: code } as Partial<T>, outcome: "SUITE", definitive: null };
  }

  async function sendOne(i: OutboxItem): Promise<Outcome> {
    if (!i.blob) return "SUITE";
    await o.store.outbox.update(i.id, { state: "ENVOI" });
    try {
      await o.api.sendReport(i.missionId, { id: i.id, blob: i.blob, capturedAt: correctedIso(i.capturedAtLocal, o.api.clockOffset()), durationMs: i.durationMs }, halt.signal);
      await o.store.outbox.markSent(i.id, now());
      o.onChange();
      return "SUITE";
    } catch (e) {
      const f = onFailure(e, i);
      await o.store.outbox.update(i.id, { ...f.patch, state: f.definitive ? "PAS_ENVOYE" : "A_ENVOYER" });
      o.onChange();
      return f.outcome;
    }
  }

  async function syncDraft(d: LocalDraft, queue: LocalDraft[]): Promise<Outcome> {
    try {
      const q = await o.api.syncQuote(d, correctedIso(d.editedAtLocal, o.api.clockOffset()), halt.signal);
      // La saisie faite pendant l'envoi est relue au moment même de l'écriture (revue I2).
      await o.store.drafts.modify(d.localDraftId, (current) => mergeServerReply(current ?? d, d, q));
      o.onChange();
      return "SUITE";
    } catch (e) {
      const code = e instanceof ApiError ? e.code : "RESEAU";
      if (e instanceof ApiError && e.status === 409 && COPY_CODES.has(code)) {
        // La version du serveur gagne (ADR-008) ; celle de l'appareil devient un nouveau brouillon (choix de Nicolas).
        let copy: LocalDraft | null = null;
        await o.store.drafts.modify(d.localDraftId, async (cur) => {
          const current = cur ?? d;
          copy = { ...current, localDraftId: newId(), quoteId: null, baseEditedAt: null, copyOf: current.quoteId, problem: code, dirty: true, state: "A_SYNCHRONISER", attempts: 0, nextTryAt: 0 };
          // La copie est écrite avant que l'original disparaisse : rien ne se perd si l'écriture échoue.
          await o.store.drafts.put(copy);
          return null;
        });
        if (copy) queue.push(copy);
        o.onChange();
        return "SUITE";
      }
      const f = onFailure(e, d);
      await o.store.drafts.modify(d.localDraftId, (cur) => ({ ...d, ...(cur ?? {}), ...f.patch, state: f.definitive ? "PAS_ENREGISTRE" : "A_SYNCHRONISER" }));
      o.onChange();
      return f.outcome;
    }
  }

  async function pass(): Promise<void> {
    if (stopped || now() < pausedUntil || !isOnline()) return;
    const all = forceDue;
    forceDue = false;
    const due = (x: { nextTryAt: number }) => all || x.nextTryAt <= now();
    for (const i of (await o.store.outbox.list()).filter((x) => x.state === "A_ENVOYER" && due(x))) {
      if (stopped || (await sendOne(i)) === "STOP") return;
    }
    const queue = (await o.store.drafts.list()).filter((d) => d.dirty && d.state === "A_SYNCHRONISER" && due(d)).sort((a, b) => a.editedAtLocal - b.editedAtLocal);
    while (queue.length > 0) {
      if (stopped || (await syncDraft(queue.shift()!, queue)) === "STOP") return;
    }
  }

  async function nextDelay(): Promise<number | null> {
    const waiting = [
      ...(await o.store.outbox.list()).filter((x) => x.state === "A_ENVOYER").map((x) => x.nextTryAt),
      ...(await o.store.drafts.list()).filter((d) => d.dirty && d.state === "A_SYNCHRONISER").map((d) => d.nextTryAt),
    ];
    if (waiting.length === 0) return null;
    const soonest = Math.max(pausedUntil, Math.min(...waiting));
    return Math.max(PERIOD_MS, soonest - now());
  }

  function plan(delay: number) {
    if (o.schedule === false || stopped) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void run(), delay);
  }

  function run(): Promise<void> {
    if (running) return running;
    const locks = (globalThis.navigator as { locks?: LockManager } | undefined)?.locks;
    // Deux onglets : un verrou du navigateur s'il existe ; sinon l'idempotence du serveur suffit.
    const once = locks ? () => locks.request("timbak-sync", () => pass()) : pass;
    running = (async () => {
      try {
        await once();
      } finally {
        running = null;
        const d = await nextDelay().catch(() => null);
        if (d !== null) plan(d);
      }
    })();
    return running;
  }

  return {
    run,
    kick: () => plan(0),
    resume: () => {
      forceDue = true;
      plan(0);
    },
    stop: () => {
      stopped = true;
      halt.abort();
      if (timer) clearTimeout(timer);
    },
  };
}

/**
 * « Réessayer » (choix de Nicolas du 15/12) : seulement pour une prise arrivée à « Toujours pas parti » après
 * 20 essais réseau ; compteur remis à 0. Un refus du serveur (mission fermée, conflit, données) ne repart jamais.
 */
export async function retryStuck(store: ScopedStore, id: string): Promise<boolean> {
  let ok = false;
  const cur = await store.outbox.get(id);
  if (cur?.state === "PAS_ENVOYE" && cur.problem === "TOUJOURS_PAS_PARTI" && cur.blob) {
    await store.outbox.update(id, { state: "A_ENVOYER", attempts: 0, nextTryAt: 0, problem: null });
    ok = true;
  }
  return ok;
}
