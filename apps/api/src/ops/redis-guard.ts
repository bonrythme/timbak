import { Redis } from "ioredis";

/** Client minimal : seule la lecture des réglages est utilisée. */
export interface RedisConfigReader {
  config(op: "GET", key: string): Promise<unknown>;
}

async function read(redis: RedisConfigReader, key: string): Promise<string | undefined> {
  const r = await redis.config("GET", key);
  return Array.isArray(r) && typeof r[1] === "string" ? r[1] : undefined;
}

/**
 * T4.3 1a (ADR-047) : en production, Redis doit garder les tâches de BullMQ sur disque et ne jamais en évincer.
 * Sinon l'API et le worker refusent de démarrer, avec un message clair. Rien n'est vérifié en développement.
 */
export async function assertRedisDurable(redis: RedisConfigReader, isProduction: boolean): Promise<void> {
  if (!isProduction) return;
  let policy: string | undefined, aof: string | undefined, fsync: string | undefined;
  try {
    [policy, aof, fsync] = await Promise.all([read(redis, "maxmemory-policy"), read(redis, "appendonly"), read(redis, "appendfsync")]);
  } catch {
    throw new Error("Impossible de vérifier les réglages de Redis (commande CONFIG refusée).");
  }
  if (policy !== "noeviction") throw new Error("Redis doit être réglé en noeviction (maxmemory-policy).");
  if (aof !== "yes") throw new Error("Redis doit garder ses données sur disque (appendonly yes).");
  if (fsync !== "everysec" && fsync !== "always") throw new Error("Redis doit écrire sur disque chaque seconde (appendfsync everysec).");
}

/** Ouvre une connexion à part, vérifie, ferme (BullMQ reçoit seulement l'adresse). */
export async function checkRedisAtStartup(redisUrl: string, isProduction: boolean): Promise<void> {
  if (!isProduction) return;
  const redis = new Redis(redisUrl, { maxRetriesPerRequest: 1, lazyConnect: true });
  try {
    await redis.connect();
    await assertRedisDurable(redis, true);
  } finally {
    redis.disconnect();
  }
}
