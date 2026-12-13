import { describe, expect, it } from "vitest";
import { checkSignaturePng, SIGNATURE_MAX_BYTES } from "./png.js";

/** En-tête PNG + bloc IHDR (suffisant pour la vérification, qui ne décode pas l'image). */
function fakePng(width: number, height: number, totalBytes = 64): Uint8Array {
  const b = new Uint8Array(Math.max(totalBytes, 33));
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const v = new DataView(b.buffer);
  v.setUint32(8, 13);
  b.set([0x49, 0x48, 0x44, 0x52], 12); // "IHDR"
  v.setUint32(16, width);
  v.setUint32(20, height);
  return b;
}

describe("checkSignaturePng", () => {
  it("accepte un PNG aux dimensions raisonnables", () => {
    expect(checkSignaturePng(fakePng(400, 150))).toEqual({ ok: true, width: 400, height: 150 });
  });
  it("refuse ce qui n'est pas un PNG", () => {
    const b = fakePng(400, 150);
    b[0] = 0xff;
    expect(checkSignaturePng(b)).toEqual({ ok: false, reason: "NOT_PNG" });
    expect(checkSignaturePng(new Uint8Array(10))).toEqual({ ok: false, reason: "NOT_PNG" });
    const noIhdr = fakePng(400, 150);
    noIhdr[12] = 0x41;
    expect(checkSignaturePng(noIhdr)).toEqual({ ok: false, reason: "NOT_PNG" });
  });
  it("refuse des dimensions absurdes", () => {
    expect(checkSignaturePng(fakePng(10_000, 10_000))).toEqual({ ok: false, reason: "BAD_SIZE" });
    expect(checkSignaturePng(fakePng(49, 150))).toEqual({ ok: false, reason: "BAD_SIZE" });
    expect(checkSignaturePng(fakePng(400, 19))).toEqual({ ok: false, reason: "BAD_SIZE" });
    expect(checkSignaturePng(fakePng(2000, 1000)).ok).toBe(true);
  });
  it("refuse au-delà de 200 Ko", () => {
    expect(SIGNATURE_MAX_BYTES).toBe(204_800);
    expect(checkSignaturePng(fakePng(400, 150, 204_801))).toEqual({ ok: false, reason: "TOO_BIG" });
    expect(checkSignaturePng(fakePng(400, 150, 204_800)).ok).toBe(true);
  });
});
