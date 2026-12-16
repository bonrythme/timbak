import { describe, expect, it } from "vitest";
import { assertRedisDurable } from "./redis-guard.js";

/* T4.3 1a (ADR-047) — en production, BullMQ ne doit jamais perdre une tâche : Redis persistant et sans éviction. */
const redis = (cfg: Record<string, string>, fail = false) => ({
  config: async (_op: "GET", key: string) => {
    if (fail) throw new Error("ERR unknown command 'CONFIG'");
    return key in cfg ? [key, cfg[key]!] : [];
  },
});
const good = { "maxmemory-policy": "noeviction", appendonly: "yes", appendfsync: "everysec" };

describe("assertRedisDurable", () => {
  it("bon réglage en production : passe", async () => {
    await expect(assertRedisDurable(redis(good), true)).resolves.toBeUndefined();
    await expect(assertRedisDurable(redis({ ...good, appendfsync: "always" }), true)).resolves.toBeUndefined();
  });
  it("éviction en production : refuse", async () => {
    await expect(assertRedisDurable(redis({ ...good, "maxmemory-policy": "allkeys-lru" }), true)).rejects.toThrow("Redis doit être réglé en noeviction");
  });
  it("sans persistance en production : refuse", async () => {
    await expect(assertRedisDurable(redis({ ...good, appendonly: "no" }), true)).rejects.toThrow("Redis doit garder ses données sur disque (appendonly yes)");
  });
  it("écriture sur disque trop rare en production : refuse", async () => {
    await expect(assertRedisDurable(redis({ ...good, appendfsync: "no" }), true)).rejects.toThrow("appendfsync everysec");
  });
  it("réglages illisibles en production : refuse", async () => {
    await expect(assertRedisDurable(redis(good, true), true)).rejects.toThrow("Impossible de vérifier les réglages de Redis");
  });
  it("développement : ne vérifie rien", async () => {
    await expect(assertRedisDurable(redis({}, true), false)).resolves.toBeUndefined();
  });
});
