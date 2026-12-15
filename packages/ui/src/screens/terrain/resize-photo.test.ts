import { describe, expect, it } from "vitest";
import { fitWithin, PHOTO_ATTEMPTS, pickAttempt } from "./resize-photo.js";

describe("réduction de la photo sur le téléphone", () => {
  it("plus grand côté ramené à la limite, proportions gardées, jamais agrandie", () => {
    expect(fitWithin(4000, 3000, 1600)).toEqual({ width: 1600, height: 1200 });
    expect(fitWithin(3000, 4000, 1600)).toEqual({ width: 1200, height: 1600 });
    expect(fitWithin(800, 600, 1600)).toEqual({ width: 800, height: 600 });
    expect(fitWithin(4000, 3000, 1280)).toEqual({ width: 1280, height: 960 });
  });
  it("essais : 1 600 px qualité 0,8, puis 0,7, puis 1 280 px ; aucun ne dépasse 2 000 px", () => {
    expect(PHOTO_ATTEMPTS.slice(0, 3)).toEqual([
      { side: 1600, quality: 0.8 },
      { side: 1600, quality: 0.7 },
      { side: 1280, quality: 0.7 },
    ]);
    expect(PHOTO_ATTEMPTS.every((a) => a.side <= 2000)).toBe(true);
  });
  it("garde le premier essai sous 450 Ko ; sinon le plus léger sous 1,5 Mo ; sinon rien", () => {
    expect(pickAttempt([300_000])).toBe(0);
    expect(pickAttempt([600_000, 420_000])).toBe(1);
    expect(pickAttempt([900_000, 700_000, 500_000, 480_000])).toBe(3);
    expect(pickAttempt([2_000_000, 1_900_000, 1_700_000, 1_600_000])).toBeNull();
  });
});
