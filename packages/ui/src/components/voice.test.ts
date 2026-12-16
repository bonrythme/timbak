import { describe, expect, it } from "vitest";
import { clampSeek, formatClock, peaks, progressText } from "./voice.js";

describe("lecteur vocal (T4.4)", () => {
  it("compteur m:ss, valeurs non finies à 0:00", () => {
    expect(formatClock(5)).toBe("0:05");
    expect(formatClock(62)).toBe("1:02");
    expect(formatClock(600)).toBe("10:00");
    expect(formatClock(59.9)).toBe("0:59");
    expect(formatClock(Number.NaN)).toBe("0:00");
    expect(formatClock(Number.POSITIVE_INFINITY)).toBe("0:00");
    expect(formatClock(-3)).toBe("0:00");
  });

  it("onde : 48 barres, silence à zéro, normalisée sur le plus fort, échantillons courts", () => {
    expect(peaks(new Float32Array(1000), 48)).toEqual(new Array(48).fill(0));
    const s = new Float32Array(4800);
    s[10] = -0.5;
    s[4799] = 0.25;
    const p = peaks(s, 48);
    expect(p).toHaveLength(48);
    expect(p[0]).toBe(1);
    expect(p[47]).toBe(0.5);
    expect(Math.max(...p)).toBe(1);
    const short = peaks(new Float32Array([0.2, -0.4, 0.1]), 48);
    expect(short).toHaveLength(48);
    expect(Math.max(...short)).toBe(1);
    expect(peaks(new Float32Array(0), 48)).toEqual(new Array(48).fill(0));
  });

  it("déplacement borné à la durée, texte pour les lecteurs d'écran", () => {
    expect(clampSeek(12, 5, 45)).toBe(17);
    expect(clampSeek(43, 5, 45)).toBe(45);
    expect(clampSeek(2, -5, 45)).toBe(0);
    expect(progressText(12, 45)).toBe("0:12 sur 0:45");
  });
});
