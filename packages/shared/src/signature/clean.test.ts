import { describe, expect, it } from "vitest";
import { cleanSignaturePixels } from "./clean.js";

function image(w: number, h: number, bg: number, ink?: { x: number; y: number; w: number; h: number; v: number }): Uint8ClampedArray {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const inside = ink && x >= ink.x && x < ink.x + ink.w && y >= ink.y && y < ink.y + ink.h;
      const v = inside ? ink.v : bg;
      d.set([v, v, v, 255], (y * w + x) * 4);
    }
  return d;
}
const alpha = (r: { rgba: Uint8ClampedArray; width: number }, x: number, y: number) => r.rgba[(y * r.width + x) * 4 + 3];

describe("cleanSignaturePixels", () => {
  it("fond blanc rendu transparent, recadré sur le trait avec 8 px de marge", () => {
    const r = cleanSignaturePixels(image(100, 50, 255, { x: 30, y: 23, w: 40, h: 4, v: 0 }), 100, 50);
    expect(r).not.toBeNull();
    expect([r!.width, r!.height]).toEqual([56, 20]);
    expect(alpha(r!, 0, 0)).toBe(0);
    expect(alpha(r!, 10, 10)).toBe(255);
    expect([...r!.rgba.slice((10 * 56 + 10) * 4, (10 * 56 + 10) * 4 + 3)]).toEqual([0x1a, 0x1a, 0x1a]);
  });
  it("trait conservé sur un fond gris clair", () => {
    const r = cleanSignaturePixels(image(100, 50, 200, { x: 30, y: 23, w: 40, h: 4, v: 60 }), 100, 50);
    expect(r && [r.width, r.height]).toEqual([56, 20]);
  });
  it("photo vide ou trop sombre : rien trouvé", () => {
    expect(cleanSignaturePixels(image(100, 50, 255), 100, 50)).toBeNull();
    expect(cleanSignaturePixels(image(100, 50, 0), 100, 50)).toBeNull();
  });
  it("le recadrage ne sort pas de l'image", () => {
    const r = cleanSignaturePixels(image(100, 50, 255, { x: 0, y: 0, w: 40, h: 4, v: 0 }), 100, 50);
    expect(r && [r.width, r.height]).toEqual([48, 12]);
  });
});
