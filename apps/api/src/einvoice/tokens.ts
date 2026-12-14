import { getSealedToken, markUnauthorizedIf, saveToken, withOrgContext, type Db } from "@timbak/db";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { EInvoicePlatform, PlatformError, PlatformTokens } from "../providers/einvoice.js";
import { openToken, sealToken } from "./token-crypto.js";

/*
 * Jetons de la plateforme (T2.4 étape 3a, ADR-032). Le jeton de renouvellement ne sert qu'une fois (rotation) : la
 * lecture planifiée, [Actualiser], l'inscription à l'annuaire et le renouvellement passent tous par
 * `withOrgSyncLock`, qui sérialise par entreprise ; un jeton renouvelé est écrit avant tout autre appel.
 */

export interface EinvoiceDeps {
  db: Db;
  platform: EInvoicePlatform;
  tokenKey: Buffer;
  now: () => Date;
}

const tokensSchema = z.object({ accessToken: z.string().min(1), refreshToken: z.string().min(1), accessExpiresAt: z.string() });
/** Marge avant l'expiration du jeton d'accès (30 min chez la plateforme). */
const EARLY_MS = 2 * 60_000;

export const sealTokens = (t: PlatformTokens, key: Buffer, orgId: string): Buffer => sealToken(JSON.stringify(t), key, orgId);
export function openTokens(sealed: Uint8Array, key: Buffer, orgId: string): PlatformTokens | null {
  const plain = openToken(sealed, key, orgId);
  if (plain === null) return null;
  try {
    const parsed = tokensSchema.safeParse(JSON.parse(plain));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * Exécute `fn` seul pour cette entreprise, dans tout Timbak (API et tâche de fond) : verrou PostgreSQL tenu par une
 * transaction ouverte pendant `fn`. Déjà pris → « OCCUPE », rien n'est fait.
 */
export async function withOrgSyncLock<T>(db: Db, orgId: string, fn: () => Promise<T>): Promise<T | "OCCUPE"> {
  return db.transaction(async (lockTx) => {
    const [r] = await lockTx.execute<{ ok: boolean }>(sql`select pg_try_advisory_xact_lock(hashtextextended(${`einvoice:sync:${orgId}`}, 0)) as ok`);
    if (!r?.ok) return "OCCUPE" as const;
    return fn();
  });
}

/**
 * Jetons utilisables (à appeler sous `withOrgSyncLock`). Renouvelés s'ils expirent bientôt, et écrits aussitôt.
 * Jeton refusé ou illisible → branchement « à reconnecter ».
 */
export async function freshTokens(deps: EinvoiceDeps, orgId: string): Promise<PlatformTokens | PlatformError> {
  const ctx = { orgId, role: "SYSTEM" as const };
  const sealed = await withOrgContext(deps.db, ctx, (tx) => getSealedToken(tx));
  if (!sealed) return { error: "NON_AUTORISE" };
  const current = openTokens(sealed, deps.tokenKey, orgId);
  const now = deps.now();
  if (current && new Date(current.accessExpiresAt).getTime() - now.getTime() > EARLY_MS) return current;
  if (!current) {
    await withOrgContext(deps.db, ctx, (tx) => markUnauthorizedIf(tx, sealed, now));
    return { error: "NON_AUTORISE" };
  }
  const next = await deps.platform.refresh(current);
  if ("error" in next) {
    if (next.error === "NON_AUTORISE") await markUnauthorized(deps, orgId, current);
    return next;
  }
  await withOrgContext(deps.db, ctx, (tx) => saveToken(tx, sealTokens(next, deps.tokenKey, orgId), now));
  return next;
}

/**
 * Un appel refusé pour accès (jeton révoqué chez la plateforme) : branchement « à reconnecter », seulement si le jeton
 * gardé est encore celui de cet appel. Une vieille lecture ne casse jamais un branchement refait entre-temps.
 */
export async function markUnauthorized(deps: EinvoiceDeps, orgId: string, used: PlatformTokens): Promise<void> {
  await withOrgContext(deps.db, { orgId, role: "SYSTEM" }, async (tx) => {
    const sealed = await getSealedToken(tx);
    if (!sealed) return;
    const kept = openTokens(sealed, deps.tokenKey, orgId);
    if (kept && kept.refreshToken === used.refreshToken && kept.accessToken === used.accessToken) await markUnauthorizedIf(tx, sealed, deps.now());
  });
}

/**
 * Jetons pour une lecture courte hors lecture planifiée (annuaire à l'émission, vérification à blanc) : le jeton
 * d'accès encore valable sert sans verrou (aucune rotation) ; sinon renouvellement sous `withOrgSyncLock`. Verrou pris
 * par une lecture en cours → INDISPONIBLE (l'appelant traite comme une panne, sans bloquer).
 */
export async function readTokens(deps: EinvoiceDeps, orgId: string): Promise<PlatformTokens | PlatformError> {
  const sealed = await withOrgContext(deps.db, { orgId, role: "SYSTEM" }, (tx) => getSealedToken(tx));
  if (!sealed) return { error: "NON_AUTORISE" };
  const current = openTokens(sealed, deps.tokenKey, orgId);
  if (current && new Date(current.accessExpiresAt).getTime() - deps.now().getTime() > EARLY_MS) return current;
  const r = await withOrgSyncLock(deps.db, orgId, () => freshTokens(deps, orgId));
  return r === "OCCUPE" ? { error: "INDISPONIBLE" } : r;
}
