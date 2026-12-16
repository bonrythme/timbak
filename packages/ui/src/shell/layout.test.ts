import { describe, expect, it } from "vitest";
import { watchWide, type WideQuery } from "./layout.js";

function fakeQuery(matches: boolean) {
  const listeners = new Set<(e: { matches: boolean }) => void>();
  const q: WideQuery & { fire(m: boolean): void; count(): number } = {
    matches,
    addEventListener: (_t, cb) => listeners.add(cb),
    removeEventListener: (_t, cb) => listeners.delete(cb),
    fire: (m) => listeners.forEach((cb) => cb({ matches: m })),
    count: () => listeners.size,
  };
  return q;
}

describe("largeur de la fenêtre (T4.4)", () => {
  it("donne l'état tout de suite (1280 px : large ; 900 px : étroit)", () => {
    const seen: boolean[] = [];
    watchWide(fakeQuery(true), (w) => seen.push(w));
    watchWide(fakeQuery(false), (w) => seen.push(w));
    expect(seen).toEqual([true, false]);
  });

  it("suit le redimensionnement puis s'arrête quand on le demande", () => {
    const q = fakeQuery(true);
    const seen: boolean[] = [];
    const stop = watchWide(q, (w) => seen.push(w));
    q.fire(false);
    q.fire(true);
    stop();
    q.fire(false);
    expect(seen).toEqual([true, false, true]);
    expect(q.count()).toBe(0);
  });
});
