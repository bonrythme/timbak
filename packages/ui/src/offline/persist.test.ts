import { describe, expect, it } from "vitest";
import { requestPersistentStorage } from "./persist.js";

describe("stockage persistant (T4.3 1c)", () => {
  it("accordé, refusé, absent ou en erreur : jamais d'exception", async () => {
    expect(await requestPersistentStorage({ storage: { persist: async () => true } })).toBe(true);
    expect(await requestPersistentStorage({ storage: { persist: async () => false } })).toBe(false);
    expect(await requestPersistentStorage({})).toBe(false);
    expect(await requestPersistentStorage({ storage: { persist: () => Promise.reject(new Error("non")) } })).toBe(false);
  });
});
