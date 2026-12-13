import { describe, expect, it } from "vitest";
import { checkSignaturePng, SIGNATURE_MAX_BYTES } from "./png.js";

const IEND = [0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82];

/** Structure PNG complète (en-tête, IHDR valide, données, IEND), sans décoder l'image. */
function fakePng(width: number, height: number, totalBytes = 64): Uint8Array {
  const b = new Uint8Array(Math.max(totalBytes, 57));
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const v = new DataView(b.buffer);
  v.setUint32(8, 13);
  b.set([0x49, 0x48, 0x44, 0x52], 12); // "IHDR"
  v.setUint32(16, width);
  v.setUint32(20, height);
  b.set([8, 6, 0, 0, 0], 24); // 8 bits, RVBA, compression 0, filtre 0, sans entrelacement
  b.set(IEND, b.length - 12);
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
  it("refuse un PNG tronqué ou aux paramètres impossibles", () => {
    expect(checkSignaturePng(fakePng(400, 150).slice(0, 40))).toEqual({ ok: false, reason: "NOT_PNG" });
    const noEnd = fakePng(400, 150, 200);
    noEnd.set(new Array(12).fill(0), 188);
    expect(checkSignaturePng(noEnd)).toEqual({ ok: false, reason: "NOT_PNG" });
    const badDepth = fakePng(400, 150);
    badDepth[24] = 7;
    expect(checkSignaturePng(badDepth)).toEqual({ ok: false, reason: "NOT_PNG" });
    const badColor = fakePng(400, 150);
    badColor[25] = 5;
    expect(checkSignaturePng(badColor)).toEqual({ ok: false, reason: "NOT_PNG" });
    const badInterlace = fakePng(400, 150);
    badInterlace[28] = 2;
    expect(checkSignaturePng(badInterlace)).toEqual({ ok: false, reason: "NOT_PNG" });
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
