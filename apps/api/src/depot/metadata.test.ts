import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripJpegMetadata, stripPngMetadata } from "./metadata.js";

/* T3.3 étape 2 (ADR-042) — nettoyage des photos déposées par le client, même si le téléphone ne l'a pas fait. */
const fx = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url));

describe("stripJpegMetadata", () => {
  it("retire APP1 (EXIF, position GPS) et les commentaires ; l'image reste octet pour octet la même", () => {
    const withExif = fx("photo-exif.jpg");
    expect(withExif.includes(Buffer.from("PhoneMaker"))).toBe(true);
    const out = stripJpegMetadata(withExif)!;
    expect(out).not.toBeNull();
    expect(out.includes(Buffer.from("PhoneMaker"))).toBe(false);
    expect(out.includes(Buffer.from("secret comment"))).toBe(false);
    expect(out.equals(fx("photo-plain.jpg"))).toBe(true);
  });

  it("garde APP2 (couleurs) et APP14, coupe ce qui suit la fin de l'image", () => {
    const plain = fx("photo-plain.jpg");
    const seg = (marker: number, body: string) => {
      const b = Buffer.from(body);
      return Buffer.concat([Buffer.from([0xff, marker, (b.length + 2) >> 8, (b.length + 2) & 0xff]), b]);
    };
    const withExtra = Buffer.concat([plain.subarray(0, 2), seg(0xe2, "ICC_PROFILE"), seg(0xee, "Adobe"), seg(0xe5, "vendor"), plain.subarray(2), Buffer.from("<script>trailing</script>")]);
    const out = stripJpegMetadata(withExtra)!;
    expect(out.includes(Buffer.from("ICC_PROFILE"))).toBe(true);
    expect(out.includes(Buffer.from("Adobe"))).toBe(true);
    expect(out.includes(Buffer.from("vendor"))).toBe(false);
    expect(out.includes(Buffer.from("trailing"))).toBe(false);
    expect(out.subarray(-2).equals(Buffer.from([0xff, 0xd9]))).toBe(true);
  });

  it("JPEG mal formé ou tronqué → refus", () => {
    const plain = fx("photo-plain.jpg");
    expect(stripJpegMetadata(Buffer.from("<html>pas une photo</html>"))).toBeNull();
    expect(stripJpegMetadata(plain.subarray(0, 40))).toBeNull();
    expect(stripJpegMetadata(plain.subarray(0, plain.length - 2))).toBeNull();
    expect(stripJpegMetadata(Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff, 1, 2]))).toBeNull();
  });
});

describe("stripPngMetadata", () => {
  it("retire tEXt, zTXt, iTXt, eXIf et tIME ; garde l'image", () => {
    const png = fx("image-text.png");
    expect(png.includes(Buffer.from("Mme Payet"))).toBe(true);
    const out = stripPngMetadata(png)!;
    expect(out.includes(Buffer.from("Mme Payet"))).toBe(false);
    expect(out.includes(Buffer.from("GPS"))).toBe(false);
    expect(out.includes(Buffer.from("IHDR"))).toBe(true);
    expect(out.includes(Buffer.from("IDAT"))).toBe(true);
    expect(out.subarray(-8, -4).toString("latin1")).toBe("IEND");
  });
  it("PNG mal formé → refus", () => {
    const png = fx("image-text.png");
    expect(stripPngMetadata(png.subarray(0, 30))).toBeNull();
    expect(stripPngMetadata(Buffer.from("not a png at all"))).toBeNull();
  });
});
