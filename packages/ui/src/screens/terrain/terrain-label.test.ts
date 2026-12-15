import { describe, expect, it } from "vitest";
import { deviceDay, earlierLabel, sentLabel } from "./terrain-label.js";

describe("textes du Mode Terrain", () => {
  it("envoyé aujourd'hui : photo à l'heure de prise, vocal avec sa durée", () => {
    expect(sentLabel({ kind: "PHOTO", capturedAt: new Date(2026, 11, 15, 10, 42).toISOString(), durationMs: null })).toBe("Photo 10:42");
    expect(sentLabel({ kind: "VOCAL", capturedAt: new Date(2026, 11, 15, 11, 5).toISOString(), durationMs: 35_000 })).toBe("Vocal 0:35");
  });
  it("jours d'avant en résumé, accordé ; rien si aucun", () => {
    expect(earlierLabel({ photos: 12, vocals: 3 })).toBe("12 photos et 3 vocaux envoyés avant");
    expect(earlierLabel({ photos: 1, vocals: 0 })).toBe("1 photo envoyée avant");
    expect(earlierLabel({ photos: 0, vocals: 1 })).toBe("1 vocal envoyé avant");
    expect(earlierLabel({ photos: 0, vocals: 0 })).toBeNull();
  });
  it("jour du téléphone", () => {
    expect(deviceDay(new Date(2026, 11, 15, 23, 59).toISOString())).toBe("2026-12-15");
  });
});
