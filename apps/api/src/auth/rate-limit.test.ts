import { describe, expect, it } from "vitest";
import { createRateLimiter } from "./rate-limit.js";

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
