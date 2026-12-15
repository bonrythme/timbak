import { describe, expect, it } from "vitest";
import { createBoundedRateLimiter, createRateLimiter } from "./rate-limit.js";

describe("limiteur d'essais", () => {
  it("bloque au-delà de la limite puis libère après la fenêtre", () => {
    let t = 0;
    const l = createRateLimiter({ max: 10, windowMs: 15 * 60_000, now: () => t });
    for (let i = 0; i < 10; i++) expect(l.hit("1.2.3.4")).toBe(true);
    expect(l.hit("1.2.3.4")).toBe(false);
    expect(l.hit("5.6.7.8")).toBe(true);
    t += 15 * 60_000 + 1;
    expect(l.hit("1.2.3.4")).toBe(true);
  });
});

describe("createBoundedRateLimiter (page de dépôt, ADR-042)", () => {
  it("limite par clé sur la fenêtre, puis repart", () => {
    let t = 0;
    const l = createBoundedRateLimiter({ max: 2, windowMs: 1000, maxKeys: 100, now: () => t });
    expect([l.hit("a"), l.hit("a"), l.hit("a")]).toEqual([true, true, false]);
    expect(l.hit("b")).toBe(true);
    t = 1001;
    expect(l.hit("a")).toBe(true);
  });
  it("nombre de clés plafonné : les plus anciennes sont chassées, la mémoire ne grossit pas", () => {
    const l = createBoundedRateLimiter({ max: 1, windowMs: 60_000, maxKeys: 3, now: () => 0 });
    for (const k of ["a", "b", "c", "d", "e"]) l.hit(k);
    expect(l.size()).toBe(3);
    // « a » a été chassée : elle repart de zéro.
    expect(l.hit("a")).toBe(true);
    expect(l.hit("e")).toBe(false);
  });
});
